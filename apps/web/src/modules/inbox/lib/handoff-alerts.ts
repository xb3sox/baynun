/**
 * Opt-in alerts (sound + browser notification) when a conversation asks for a
 * teammate. The setting is per browser; the rules here are pure so they test
 * without a DOM.
 */
import type { NotificationType } from "./notifications";

export const HANDOFF_ALERTS_KEY = "baynun:inbox:handoff-alerts";

/** Only an explicit "on" turns alerts on: they stay off by default. */
export const parseAlertsSetting = (raw: string | null): boolean => raw === "on";

/**
 * Unread handoffs not seen in an earlier poll. With no earlier poll (`seen`
 * is null) nothing is fresh: the first load must not ring for old handoffs.
 */
export function freshHandoffs<
  T extends { id: string; type: NotificationType; readAt: string | null },
>(
  seen: ReadonlySet<string> | null,
  items: T[],
): { fresh: T[]; seen: Set<string> } {
  const next = new Set(seen ?? []);
  const fresh: T[] = [];
  for (const item of items) {
    if (next.has(item.id)) continue;
    next.add(item.id);
    if (seen && item.type === "escalation" && !item.readAt) fresh.push(item);
  }
  return { fresh, seen: next };
}
