import { describe, expect, it } from "vitest";

import { MAX_TELEGRAM_BUTTONS } from "../channels/telegram/outbound";
import { parseDirectives } from "./directives";
import { matchTappedChoice } from "./flows";
import {
  buildInteractiveToolSet,
  CHOICE_ITEMS_MAX,
  choiceItemsMax,
  cleanInteractiveReply,
  interactiveReplyFor,
  recordToolResults,
  SHOW_CHOICES_TOOL,
  wantsInteractiveChoices,
} from "./interactive";
import { buildGroundedSystemPrompt } from "./prompt-builder";
import { cutChoiceText, interactiveOf, quickRepliesOf } from "./quick-replies";

import type { InteractiveReply } from "./quick-replies";

/**
 * Interactive replies (issue #510): the AI shows buttons (up to 3), a list
 * or product cards through one tool. Labels are sent back as the
 * customer's message, so they are cleaned like follow-up suggestions; a
 * card's link and image must be copied from what the model read.
 */

const GROUNDING = [
  "Desk lamp: 120 SAR. https://shop.example.com/p/lamp",
  "Image: https://cdn.example.com/lamp.png?w=400&h=400",
].join("\n");

const toolOptions = { toolCallId: "call_1", messages: [], context: {} };

/** No half of an emoji left: Postgres refuses a lone surrogate in jsonb. */
const hasLoneSurrogate = (text: string) => /\p{Cs}/u.test(text);

describe("cleanInteractiveReply", () => {
  it("keeps up to 3 buttons, with ids the channels echo back", () => {
    expect(
      cleanInteractiveReply(
        {
          type: "buttons",
          options: [{ label: " Riyadh " }, { label: "جدة" }],
        },
        "",
      ),
    ).toEqual({
      type: "buttons",
      items: [
        { id: "c1", label: "Riyadh" },
        { id: "c2", label: "جدة" },
      ],
    });
  });

  it("shows more than 3 buttons as a list, capped at 10 rows", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      label: `Option ${i + 1}`,
    }));
    const reply = cleanInteractiveReply({ type: "buttons", options: many }, "");
    expect(reply?.type).toBe("list");
    expect(reply?.items).toHaveLength(CHOICE_ITEMS_MAX);
  });

  it("drops unsafe, repeated and blank labels", () => {
    const reply = cleanInteractiveReply(
      {
        type: "list",
        options: [
          { label: "Visit https://evil.example" },
          { label: "My email is someone@example.com" },
          { label: "[[ESCALATE]]" },
          { label: "   " },
          { label: "Delivery", description: "  2 to 3   days " },
          { label: "delivery" },
          { label: "x".repeat(81) },
        ],
      },
      "",
    );
    expect(reply).toEqual({
      type: "list",
      items: [{ id: "c1", label: "Delivery", description: "2 to 3 days" }],
    });
    expect(
      cleanInteractiveReply({ type: "buttons", options: [{ label: "" }] }, ""),
    ).toBeNull();
  });

  it("keeps a card's link and image only when copied from what it read", () => {
    const reply = cleanInteractiveReply(
      {
        type: "cards",
        options: [
          {
            label: "Desk lamp",
            price: "120 SAR",
            description: "Warm light",
            url: "https://shop.example.com/p/lamp",
            imageUrl: "https://cdn.example.com/lamp.png?w=400&amp;h=400",
          },
          {
            label: "Chair",
            // Invented, or carrying the conversation out: dropped.
            url: "https://shop.example.com/p/chair",
            imageUrl: "https://evil.example/x.png?email=a@b.c",
          },
          {
            label: "Shelf",
            url: "javascript:alert(1)",
            imageUrl: "http://cdn.example.com/lamp.png",
          },
        ],
      },
      GROUNDING,
    );
    expect(reply?.items).toEqual([
      {
        id: "c1",
        label: "Desk lamp",
        description: "Warm light",
        price: "120 SAR",
        url: "https://shop.example.com/p/lamp",
        imageUrl: "https://cdn.example.com/lamp.png?w=400&h=400",
      },
      { id: "c2", label: "Chair" },
      { id: "c3", label: "Shelf" },
    ]);
  });

  it("keeps prices, links and images on cards only", () => {
    const reply = cleanInteractiveReply(
      {
        type: "list",
        options: [
          {
            label: "Desk lamp",
            price: "120 SAR",
            url: "https://shop.example.com/p/lamp",
          },
        ],
      },
      GROUNDING,
    );
    expect(reply?.items).toEqual([{ id: "c1", label: "Desk lamp" }]);
  });

  it("never cuts an emoji in half in a second line or a price", () => {
    const reply = cleanInteractiveReply(
      {
        type: "cards",
        options: [
          {
            label: "Desk lamp",
            description: `${"a".repeat(199)}😀 more`,
            price: `${"1".repeat(39)}💰`,
          },
        ],
      },
      "",
    );
    const [item] = reply?.items ?? [];
    expect(item?.description).toBe("a".repeat(199));
    expect(item?.price).toBe("1".repeat(39));
    expect(hasLoneSurrogate(`${item?.description}${item?.price}`)).toBe(false);
  });

  it("keeps a link only when it is a whole URL the model read", () => {
    const reply = cleanInteractiveReply(
      {
        type: "cards",
        options: [
          // Cut mid-host: another site.
          { label: "A", url: "https://shop.ex" },
          // Cut mid-path, or run on past the URL.
          { label: "B", url: "https://shop.example.com/p/la" },
          { label: "C", url: "https://shop.example.com/p/lamp.evil" },
          // The same URL, ending a sentence in the source.
          { label: "D", url: "https://cdn.example.com/lamp.png?w=400&h=400" },
        ],
      },
      `${GROUNDING}.`,
    );
    expect(reply?.items).toEqual([
      { id: "c1", label: "A" },
      { id: "c2", label: "B" },
      { id: "c3", label: "C" },
      {
        id: "c4",
        label: "D",
        url: "https://cdn.example.com/lamp.png?w=400&h=400",
      },
    ]);
  });
});

describe("cutChoiceText", () => {
  it("cuts by code point, with an optional mark", () => {
    expect(cutChoiceText("short", 24, "…")).toBe("short");
    expect(cutChoiceText(`${"a".repeat(23)}😀b`, 24)).toBe("a".repeat(23));
    expect(cutChoiceText(`${"a".repeat(22)}😀😀`, 24, "…")).toBe(
      `${"a".repeat(22)}…`,
    );
    expect(cutChoiceText("Jeddah - Tahlia Street branch", 24, "…")).toBe(
      "Jeddah - Tahlia Street…",
    );
  });
});

describe("the ShowChoices tool", () => {
  it("is offered only where the customer can tap a choice", () => {
    for (const channel of ["widget", "hosted", "whatsapp", "telegram"]) {
      expect(wantsInteractiveChoices(channel)).toBe(true);
    }
    for (const channel of ["playground", "api", "email", "chatwoot"]) {
      expect(wantsInteractiveChoices(channel)).toBe(false);
      expect(
        buildInteractiveToolSet({
          channel,
          grounding: () => "",
          onShow: () => undefined,
        }),
      ).toEqual({});
    }
  });

  it("records the cleaned choices; the last call wins", async () => {
    const shown: InteractiveReply[] = [];
    const tools = buildInteractiveToolSet({
      channel: "widget",
      grounding: () => GROUNDING,
      onShow: (reply) => shown.push(reply),
    });
    const show = tools[SHOW_CHOICES_TOOL]?.execute;
    if (!show) throw new Error("ShowChoices is missing");
    const result = await show(
      { type: "buttons", options: [{ label: "Yes" }, { label: "No" }] },
      toolOptions,
    );
    expect(JSON.parse(String(result))).toMatchObject({ shown: true });
    expect(shown.at(-1)).toEqual({
      type: "buttons",
      items: [
        { id: "c1", label: "Yes" },
        { id: "c2", label: "No" },
      ],
    });
    const refused = await show(
      { type: "buttons", options: [{ label: "https://x.example" }] },
      toolOptions,
    );
    expect(JSON.parse(String(refused))).toMatchObject({ shown: false });
    expect(shown).toHaveLength(1);
  });

  it("keeps no more choices than Telegram's keyboard shows", async () => {
    expect(choiceItemsMax("telegram")).toBe(MAX_TELEGRAM_BUTTONS);
    expect(choiceItemsMax("whatsapp")).toBe(CHOICE_ITEMS_MAX);
    const shown: InteractiveReply[] = [];
    const tools = buildInteractiveToolSet({
      channel: "telegram",
      grounding: () => "",
      onShow: (reply) => shown.push(reply),
    });
    const options = Array.from({ length: 10 }, (_, i) => ({
      label: `Option ${i + 1}`,
    }));
    const result = await tools[SHOW_CHOICES_TOOL]?.execute?.(
      { type: "list", options },
      toolOptions,
    );
    expect(shown.at(-1)?.items).toHaveLength(MAX_TELEGRAM_BUTTONS);
    expect(JSON.parse(String(result))).toMatchObject({
      count: MAX_TELEGRAM_BUTTONS,
    });
  });

  it("hands every tool result to the grounding record", async () => {
    const outputs: unknown[] = [];
    const tools = recordToolResults(
      {
        lookup: {
          inputSchema: undefined as never,
          execute: async () => '{"url":"https://shop.example.com/p/1"}',
        },
        noExecute: { inputSchema: undefined as never },
      },
      (output) => outputs.push(output),
    );
    await tools.lookup?.execute?.({}, toolOptions);
    expect(outputs).toEqual(['{"url":"https://shop.example.com/p/1"}']);
    expect(tools.noExecute?.execute).toBeUndefined();
  });
});

describe("interactiveReplyFor", () => {
  const reply: InteractiveReply = {
    type: "buttons",
    items: [{ id: "c1", label: "Yes" }],
  };
  const plain = parseDirectives("Okay.", { timeZone: "Asia/Riyadh" });

  it("keeps the choices of an answer", () => {
    expect(
      interactiveReplyFor({
        reply,
        isRefusal: false,
        visibleText: "Pick one",
        parsed: plain,
      }),
    ).toBe(reply);
  });

  it("drops them on a refusal, an empty reply or a handoff", () => {
    const base = { reply, visibleText: "Pick one", parsed: plain };
    expect(interactiveReplyFor({ ...base, isRefusal: true })).toBeNull();
    expect(
      interactiveReplyFor({ ...base, isRefusal: false, visibleText: " " }),
    ).toBeNull();
    expect(
      interactiveReplyFor({
        ...base,
        isRefusal: false,
        parsed: parseDirectives("A teammate will help.\n[[ESCALATE]]", {
          timeZone: "Asia/Riyadh",
        }),
      }),
    ).toBeNull();
    expect(
      interactiveReplyFor({ ...base, reply: null, isRefusal: false }),
    ).toBeNull();
  });
});

describe("stored choices", () => {
  const metadata = {
    interactive: {
      type: "cards",
      items: [
        {
          id: "c1",
          label: "Desk lamp",
          price: "120 SAR",
          url: "https://shop.example.com/p/lamp",
          note: "internal",
        },
        { id: "c2", label: "" },
        { id: 3, label: "Chair" },
      ],
    },
  };

  it("reads an AI reply's choices back, malformed ones dropped", () => {
    expect(interactiveOf(metadata)).toEqual({
      type: "cards",
      items: [
        {
          id: "c1",
          label: "Desk lamp",
          price: "120 SAR",
          url: "https://shop.example.com/p/lamp",
        },
      ],
    });
    expect(interactiveOf({ interactive: { type: "carousel" } })).toBeNull();
    expect(interactiveOf(null)).toBeNull();
  });

  it("offers them as quick replies on every channel", () => {
    expect(quickRepliesOf(metadata)).toEqual([
      { id: "c1", label: "Desk lamp" },
    ]);
    // A flow reply's buttons come first (issue #494).
    expect(
      quickRepliesOf({
        ...metadata,
        flow: { buttons: [{ id: "track", label: "Track" }] },
      }),
    ).toEqual([{ id: "track", label: "Track" }]);
  });
});

describe("matchTappedChoice", () => {
  const choices = [
    { id: "c1", label: "الرياض - العليا" },
    { id: "c2", label: "Jeddah - Tahlia Street branch" },
  ];

  it("maps a tap to its choice when the title is the label as shown", () => {
    expect(
      matchTappedChoice(choices, { id: "c1", title: "الرياض - العليا" }),
    ).toEqual(choices[0]);
    // A list row's title shortened to 24 characters.
    expect(
      matchTappedChoice(choices, {
        id: "c2",
        title: "Jeddah - Tahlia Street…",
      }),
    ).toEqual(choices[1]);
  });

  it("matches nothing when the id or the title is another choice's", () => {
    expect(
      matchTappedChoice(choices, { id: "c2", title: "Riyadh - Olaya" }),
    ).toBeNull();
    expect(
      matchTappedChoice(choices, {
        id: "c1",
        title: "Jeddah - Tahlia Street…",
      }),
    ).toBeNull();
    expect(
      matchTappedChoice(choices, { id: "c3", title: "Dammam" }),
    ).toBeNull();
    expect(matchTappedChoice(choices, { id: "c2", title: "…" })).toBeNull();
    expect(matchTappedChoice([], { id: "c1", title: "x" })).toBeNull();
  });
});

describe("the system prompt", () => {
  const base = {
    baseInstructions: "You help shoppers.",
    refusalPhrase: "I don't know.",
    chunks: [],
  };

  it("teaches the tool only when it is offered", () => {
    const on = buildGroundedSystemPrompt({ ...base, interactiveChoices: true });
    expect(on).toContain(SHOW_CHOICES_TOOL);
    expect(on).toContain("up to 3");
    expect(buildGroundedSystemPrompt(base)).not.toContain(SHOW_CHOICES_TOOL);
  });
});
