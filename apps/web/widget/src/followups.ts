/**
 * Suggested follow-up replies (issue #101): up to three chips under the
 * newest AI answer. A chip sends its text as the visitor's message. The
 * server only sends them while the agent's toggle is on.
 */
export const FOLLOW_UPS_MAX = 3;

/** The `suggestions` of one stored message, as the server sent them. */
export function followUpsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((s): s is string => typeof s === "string" && !!s.trim())
    .slice(0, FOLLOW_UPS_MAX);
}

/**
 * The chips to show now: the newest message's suggestions, only when it is
 * an AI answer, the AI still handles the conversation and no turn is in
 * flight.
 */
export function visibleFollowUps(
  last: { role: string; suggestions?: string[] } | undefined,
  state: { handling: string; busy: boolean },
): string[] {
  if (!last || last.role !== "assistant") return [];
  if (state.busy || state.handling !== "ai") return [];
  return last.suggestions ?? [];
}

/** Fills `box` with one chip per suggestion; hidden when there are none. */
export function fillFollowUps(
  doc: Document,
  box: HTMLElement,
  list: readonly string[],
  onPick: (text: string) => void,
): void {
  box.replaceChildren(
    ...list.map((text) => {
      const chip = doc.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      // Each suggestion picks its own direction, whatever the page's.
      chip.dir = "auto";
      chip.textContent = text;
      chip.addEventListener("click", () => onPick(text));
      return chip;
    }),
  );
  box.hidden = list.length === 0;
}
