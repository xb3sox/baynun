/** Pure rules for the notification bell: what a row says, links to, and groups under. */
export type NotificationType = "escalation" | "lead" | "appointment" | "system";

/** Notification titles are stored in English by the API; this picks the translation. */
export type NotificationKind =
  | "escalation"
  | "lead"
  | "appointment"
  | "sendFailed"
  | "slaAtRisk"
  | "slaBreached"
  | "assigned"
  | "customerReplied"
  | "system";

/** English titles the API stores for `system` notices, by kind. */
const SYSTEM_TITLES = new Map<string, NotificationKind>([
  ["A WhatsApp message could not be sent", "sendFailed"],
  // Inbox SLA alerts (issue #521); the body is the policy name.
  ["SLA at risk", "slaAtRisk"],
  ["SLA breached", "slaBreached"],
  // A conversation on this teammate (issue #1061).
  ["A conversation was assigned to you", "assigned"],
  ["A customer wrote in a conversation you handle", "customerReplied"],
]);

export function notificationKind(item: {
  type: NotificationType;
  title: string;
}): NotificationKind {
  if (item.type === "system") {
    return SYSTEM_TITLES.get(item.title) ?? "system";
  }
  return item.type;
}

/** Kinds whose body is worth showing under the title (a name, not prose). */
export function notificationShowsBody(kind: NotificationKind): boolean {
  return (
    kind === "lead" ||
    kind === "appointment" ||
    kind === "slaAtRisk" ||
    kind === "slaBreached"
  );
}

/**
 * The bell lists the newest unread notifications only (the API filters per
 * user), so the badge and the list always agree. At the cap the badge reads
 * "99+" (see `formatBadgeCount`).
 */
export const NOTIFICATION_PAGE = 100;

/** Unread rows in a list that may still carry read ones (legacy workspace marks). */
export const unreadCount = (items: { readAt: string | null }[]): number =>
  items.filter((item) => !item.readAt).length;

export interface NotificationPaths {
  conversation: (id: string) => string;
  leads: string;
  appointments: string;
}

/** Where a notification leads: a conversation, or the leads / appointments list. */
export function notificationHref(
  item: { type: NotificationType; resourceRef: string | null },
  paths: NotificationPaths,
): string | null {
  switch (item.type) {
    case "escalation":
    case "system":
      return item.resourceRef ? paths.conversation(item.resourceRef) : null;
    case "lead":
      return paths.leads;
    case "appointment":
      return paths.appointments;
  }
}

export type NotificationGroupId = "today" | "yesterday" | "earlier";

function dayStart(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Newest-first rows grouped by local day; empty groups are left out. */
export function groupNotifications<T extends { createdAt: string }>(
  items: T[],
  now: number = Date.now(),
): { id: NotificationGroupId; items: T[] }[] {
  const today = dayStart(now);
  const yesterday = dayStart(today - 1);
  const groups: Record<NotificationGroupId, T[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  };
  for (const item of items) {
    const day = dayStart(new Date(item.createdAt).getTime());
    const id: NotificationGroupId =
      day >= today ? "today" : day >= yesterday ? "yesterday" : "earlier";
    groups[id].push(item);
  }
  return (["today", "yesterday", "earlier"] as const)
    .filter((id) => groups[id].length > 0)
    .map((id) => ({ id, items: groups[id] }));
}
