import type { ActivityEvent } from "./api";

/** The words for who did it, and the name they take, if any. */
export type Actor =
  | { kind: "person"; name: string }
  | { kind: "words"; key: ActorWords; name?: string };

type ActorWords =
  | "activity.automatic"
  | "activity.formerTeammate"
  | "st.actorStaff"
  | "st.actorStaffFor";

/** The server names people; Baynun's staff stay without a name (#1076). */
export function actorOf({ actor }: Pick<ActivityEvent, "actor">): Actor {
  if (actor.kind === "system") {
    return { kind: "words", key: "activity.automatic" };
  }
  if (actor.kind === "staff") {
    return actor.onBehalfOf
      ? { kind: "words", key: "st.actorStaffFor", name: actor.onBehalfOf }
      : { kind: "words", key: "st.actorStaff" };
  }
  return actor.name
    ? { kind: "person", name: actor.name }
    : { kind: "words", key: "activity.formerTeammate" };
}

/**
 * Where the words for an action may be, the most exact first. A code nobody
 * wrote words for says which part of the workspace it is about.
 */
export const actionKeys = (action: string) =>
  [
    `activity.actions.${action}`,
    `st.audit.${action}`,
    `st.auditArea.${action.split(".")[0]}`,
  ] as const;
