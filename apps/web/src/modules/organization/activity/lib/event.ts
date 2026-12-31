import type { ActivityEvent, MemberNames } from "./api";

/** Who did it, as the log says it. */
export type Actor =
  | { kind: "person"; name: string }
  /** `unknown`: a person whose name did not load. */
  | { kind: "automatic" | "baynun" | "former" | "unknown" };

/** Only Baynun's own staff can do this. */
const BY_BAYNUN = "billing.founding_seat.";

/**
 * `names` is undefined until every member has loaded: nobody is called a
 * former teammate because a request failed.
 */
export function actorOf(
  event: Pick<ActivityEvent, "action" | "actorId" | "actorType">,
  names: MemberNames | undefined,
): Actor {
  if (event.actorType !== "user") return { kind: "automatic" };
  if (event.action.startsWith(BY_BAYNUN)) return { kind: "baynun" };
  if (!names) return { kind: "unknown" };
  const name = event.actorId ? names[event.actorId] : undefined;
  return name ? { kind: "person", name } : { kind: "former" };
}

const NAME_FIELDS = ["name", "title", "key", "toolName"] as const;

/**
 * The name of what changed, when the entry has one: a label, a field, an
 * action. Nothing else of the entry is shown, and never an address or a device.
 */
export function subjectOf({
  diff,
}: Pick<ActivityEvent, "diff">): string | undefined {
  for (const field of NAME_FIELDS) {
    const value: unknown = diff?.[field];
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}
