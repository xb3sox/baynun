import { tool } from "ai";
import * as z from "zod";

import { neutralizeDirectiveTokens } from "./directives";
import { cleanTapText } from "./follow-ups";
import { cutChoiceText, INTERACTIVE_TYPES } from "./quick-replies";

import type { ParsedDirectives } from "./directives";
import type { InteractiveItem, InteractiveReply } from "./quick-replies";
import type { ToolSet } from "ai";

/**
 * Interactive replies (issue #510): the AI answers with tappable choices
 * where they help, through one tool, `ShowChoices`: up to 3 buttons, a list
 * (up to 10 rows, each with a second line) or product cards (price, image
 * and page link). The choices are stored on the reply
 * (`message.metadata.interactive`, see `quick-replies.ts`); the widget and
 * hosted page render them, WhatsApp sends reply buttons or a list (numbered
 * text past Meta's limits) and Telegram inline buttons. A tap sends the
 * label back as the customer's message.
 */

export const SHOW_CHOICES_TOOL = "ShowChoices";
export const CHOICE_BUTTONS_MAX = 3;
export const CHOICE_ITEMS_MAX = 10;
export const CHOICE_LABEL_MAX_CHARS = 80;
export const CHOICE_DESCRIPTION_MAX_CHARS = 200;
export const CHOICE_PRICE_MAX_CHARS = 40;
const CHOICE_URL_MAX_CHARS = 2048;

/**
 * Channels whose customer can tap a choice. The playground shows no
 * choices yet, and the Public API, email and the Chatwoot bridge have none:
 * there the model lists options in its text.
 */
const INTERACTIVE_CHANNELS: ReadonlySet<string> = new Set([
  "widget",
  "hosted",
  "whatsapp",
  "telegram",
]);

export function wantsInteractiveChoices(channel: string): boolean {
  return INTERACTIVE_CHANNELS.has(channel);
}

/**
 * Most choices a channel shows: Telegram's inline keyboard keeps 8
 * (`MAX_TELEGRAM_BUTTONS` in channels/telegram/outbound.ts), so no choice
 * is stored that the customer cannot tap.
 */
export function choiceItemsMax(channel: string): number {
  return channel === "telegram" ? 8 : CHOICE_ITEMS_MAX;
}

const showChoicesInputSchema = z.object({
  type: z
    .enum(INTERACTIVE_TYPES)
    .describe(
      "buttons: up to 3 short choices. list: up to 10 choices, each with an optional description. cards: up to 10 products or services from <context> or a tool result.",
    ),
  options: z
    .array(
      z.object({
        label: z
          .string()
          .describe(
            "The choice in the customer's language, as they would answer (buttons: at most 20 characters). A tap sends it as their message.",
          ),
        description: z
          .string()
          .optional()
          .describe("list and cards: one short line under the label"),
        price: z
          .string()
          .optional()
          .describe("cards: the price exactly as <context> or a tool gave it"),
        imageUrl: z
          .string()
          .optional()
          .describe(
            "cards: an https image URL copied exactly from <context> or a tool result",
          ),
        url: z
          .string()
          .optional()
          .describe(
            "cards: the https page URL copied exactly from <context> or a tool result",
          ),
      }),
    )
    .min(1),
});

export type ShowChoicesInput = z.infer<typeof showChoicesInputSchema>;

// Control and format characters (bidi overrides, zero-width).
const INVISIBLE_RE = /[\p{Cc}\p{Cf}]/gu;

/** A second line or a price: one plain line, no directive token. */
function cleanLine(raw: string | undefined, maxChars: number) {
  const text = neutralizeDirectiveTokens(
    (raw ?? "").replace(INVISIBLE_RE, "").replace(/\s+/gu, " ").trim(),
  );
  return cutChoiceText(text, maxChars).trim() || undefined;
}

// An https URL in what the model read, up to a space, quote or bracket.
const GROUNDING_URL_RE = /https:\/\/[^\s"'<>()[\]{}`]+/gu;

/** Every whole https URL in `grounding`, sentence punctuation dropped. */
function groundingUrls(grounding: string): Set<string> {
  const urls = grounding.replaceAll("&amp;", "&").match(GROUNDING_URL_RE);
  return new Set((urls ?? []).map((url) => url.replace(/[.,;:!?]+$/u, "")));
}

/**
 * An https URL the model copied from what it read this turn (the agent's
 * instructions, the sources, a tool result). Anything else is dropped: an
 * invented page link, or an image URL that would carry the conversation to
 * another host when the widget loads it.
 */
function groundedUrl(raw: string | undefined, grounding: ReadonlySet<string>) {
  const value = (raw ?? "").trim().replaceAll("&amp;", "&");
  if (!value || value.length > CHOICE_URL_MAX_CHARS) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    return undefined;
  }
  return grounding.has(value) ? value : undefined;
}

/**
 * The tool's input as stored: labels cleaned like follow-up suggestions and
 * de-duplicated, at most `maxItems` choices (more than 3 buttons become a
 * list), card fields on cards only. Null when no choice is left.
 */
export function cleanInteractiveReply(
  input: ShowChoicesInput,
  grounding: string,
  maxItems = CHOICE_ITEMS_MAX,
): InteractiveReply | null {
  const isCards = input.type === "cards";
  const urls = isCards ? groundingUrls(grounding) : new Set<string>();
  const seen = new Set<string>();
  const items: InteractiveItem[] = [];
  for (const option of input.options) {
    const label = cleanTapText(option.label, CHOICE_LABEL_MAX_CHARS);
    if (!label) continue;
    const key = label.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const description = cleanLine(
      option.description,
      CHOICE_DESCRIPTION_MAX_CHARS,
    );
    const price = isCards
      ? cleanLine(option.price, CHOICE_PRICE_MAX_CHARS)
      : undefined;
    const url = isCards ? groundedUrl(option.url, urls) : undefined;
    const imageUrl = isCards ? groundedUrl(option.imageUrl, urls) : undefined;
    items.push({
      id: `c${items.length + 1}`,
      label,
      ...(description && input.type !== "buttons" ? { description } : {}),
      ...(price ? { price } : {}),
      ...(url ? { url } : {}),
      ...(imageUrl ? { imageUrl } : {}),
    });
    if (items.length === maxItems) break;
  }
  if (items.length === 0) return null;
  const type =
    input.type === "buttons" && items.length > CHOICE_BUTTONS_MAX
      ? "list"
      : input.type;
  return { type, items };
}

/**
 * The `ShowChoices` tool, on channels that show choices. `grounding` is
 * what the model read so far (card links must come from it); the last
 * call's choices are the reply's.
 */
export function buildInteractiveToolSet(input: {
  channel: string;
  grounding: () => string;
  onShow: (reply: InteractiveReply) => void;
}): ToolSet {
  if (!wantsInteractiveChoices(input.channel)) return {};
  return {
    [SHOW_CHOICES_TOOL]: tool({
      description:
        "Show tappable choices under your reply: buttons (up to 3), a list (up to 10) or product cards (up to 10). Call it together with your reply text, at most once.",
      inputSchema: showChoicesInputSchema,
      execute: async (args) => {
        const reply = cleanInteractiveReply(
          args,
          input.grounding(),
          choiceItemsMax(input.channel),
        );
        if (!reply) {
          return JSON.stringify({
            shown: false,
            error: "No usable choice: labels must be short plain text.",
          });
        }
        input.onShow(reply);
        return JSON.stringify({
          shown: true,
          type: reply.type,
          count: reply.items.length,
          note: "Shown under your reply. Do not list them again in your text.",
        });
      },
    }),
  };
}

/**
 * Wraps each tool so its result is also handed to `record`: card links are
 * accepted when a tool returned them (issue #510).
 */
export function recordToolResults(
  tools: ToolSet,
  record: (output: unknown) => void,
): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, entry]) => {
      const execute = entry.execute;
      if (!execute) return [name, entry];
      return [
        name,
        {
          ...entry,
          execute: async (...args: Parameters<typeof execute>) => {
            const output: unknown = await execute(...args);
            record(output);
            return output;
          },
        },
      ];
    }),
  );
}

/**
 * The choices stored with a completed reply: none for a refusal, an empty
 * reply, or a reply that hands the customer to a person.
 */
export function interactiveReplyFor(input: {
  reply: InteractiveReply | null;
  isRefusal: boolean;
  visibleText: string;
  parsed: ParsedDirectives;
}): InteractiveReply | null {
  if (!input.reply || input.isRefusal || !input.visibleText.trim()) {
    return null;
  }
  return input.parsed.escalate ? null : input.reply;
}
