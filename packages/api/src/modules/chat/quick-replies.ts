/**
 * Tappable choices stored on a reply: a flow reply's quick replies (issue
 * #494, `metadata.flow.buttons`) and an AI reply's buttons, list or cards
 * (issue #510, `metadata.interactive`). Read by the public message
 * serializer (widget and hosted page), the WhatsApp outbox (interactive
 * replies) and the Telegram push (inline buttons). Pure: anything malformed
 * is dropped.
 */
export interface QuickReply {
  id: string;
  label: string;
}

/** Where an AI reply's choices are stored on the message. */
export const INTERACTIVE_METADATA_KEY = "interactive";

export const INTERACTIVE_TYPES = ["buttons", "list", "cards"] as const;
export type InteractiveType = (typeof INTERACTIVE_TYPES)[number];

/** One choice; a tap sends its label as the customer's message. */
export interface InteractiveItem extends QuickReply {
  /** A list row's or card's second line. */
  description?: string;
  /** Cards only, as the model read it. */
  price?: string;
  /** Cards only: https, copied from what the model read. */
  imageUrl?: string;
  url?: string;
}

/** An AI reply's choices (`message.metadata.interactive`). */
export interface InteractiveReply {
  type: InteractiveType;
  items: InteractiveItem[];
}

const ITEM_TEXT_FIELDS = ["description", "price", "imageUrl", "url"] as const;

const isInteractiveType = (value: unknown): value is InteractiveType =>
  INTERACTIVE_TYPES.some((known) => known === value);

/** A stored AI reply's choices, or null. */
export function interactiveOf(
  metadata: Record<string, unknown> | null | undefined,
): InteractiveReply | null {
  const stored = metadata?.[INTERACTIVE_METADATA_KEY];
  if (!stored || typeof stored !== "object") return null;
  const { type, items } = stored as { type?: unknown; items?: unknown };
  if (!isInteractiveType(type) || !Array.isArray(items)) return null;
  const kept = items.flatMap((item: unknown): InteractiveItem[] => {
    if (!item || typeof item !== "object") return [];
    const fields = item as Record<string, unknown>;
    const { id, label } = fields;
    if (typeof id !== "string" || typeof label !== "string" || !label) {
      return [];
    }
    const out: InteractiveItem = { id, label };
    for (const key of ITEM_TEXT_FIELDS) {
      const value = fields[key];
      if (typeof value === "string" && value) out[key] = value;
    }
    return [out];
  });
  return kept.length > 0 ? { type, items: kept } : null;
}

/** Every choice of a reply: a flow's buttons, else the AI's choices. */
export function quickRepliesOf(
  metadata: Record<string, unknown> | null | undefined,
): QuickReply[] {
  const flowButtons = flowButtonsOf(metadata);
  if (flowButtons.length > 0) return flowButtons;
  return (
    interactiveOf(metadata)?.items.map(({ id, label }) => ({ id, label })) ?? []
  );
}

/**
 * `text` in at most `max` UTF-16 units, cut between code points: half an
 * emoji is no character, and Postgres refuses it in jsonb. A cut text ends
 * with `mark` (e.g. "…"), counted in `max`.
 */
export function cutChoiceText(text: string, max: number, mark = ""): string {
  if (text.length <= max) return text;
  let out = "";
  for (const char of text) {
    if (out.length + char.length + mark.length > max) break;
    out += char;
  }
  return `${out.trimEnd()}${mark}`;
}

function flowButtonsOf(
  metadata: Record<string, unknown> | null | undefined,
): QuickReply[] {
  const flow = metadata?.flow;
  if (!flow || typeof flow !== "object") return [];
  const buttons = (flow as { buttons?: unknown }).buttons;
  if (!Array.isArray(buttons)) return [];
  return buttons.flatMap((button: unknown) => {
    if (!button || typeof button !== "object") return [];
    const { id, label } = button as { id?: unknown; label?: unknown };
    return typeof id === "string" && typeof label === "string" && label
      ? [{ id, label }]
      : [];
  });
}
