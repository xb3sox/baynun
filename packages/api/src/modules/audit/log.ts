/**
 * The audit log as the settings page shows it (#1076): what happened, who did
 * it and when. The stored change details, IP address and user agent stay on
 * the server: older entries can hold a customer's words.
 */
import * as z from "zod";

import { MemberRole, UserRole } from "@workspace/auth";
import { and, eq, inArray } from "@workspace/db";
import { member, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { listWorkspaceAuditEvents } from "./service";

import type { SelectAuditEvent } from "@workspace/db/schema";

const PAGE_SIZE = 50;

export interface AuditLogEntry {
  id: string;
  action: string;
  /**
   * `person` has a name while the account exists; `staff` is Baynun's own
   * team, without a name; `system` is an automatic change.
   */
  actor: { kind: "person" | "staff" | "system"; name: string | null };
  /** Team changes: the member it is about, unless they did it themselves. */
  member: string | null;
  /** Team changes: the role invited to or given. */
  role: MemberRole | null;
  createdAt: string;
}

export interface AuditLogPage {
  entries: AuditLogEntry[];
  /** `before` of the next, older page; null on the last. */
  nextBefore: number | null;
  /** The workspace's, for the times. */
  timeZone: string;
}

const teamDiffSchema = z.object({ role: z.enum(MemberRole) });

const memberIdOf = (event: SelectAuditEvent) =>
  event.action.startsWith("team.") && event.resourceType === "member"
    ? event.resourceId
    : null;

/** The people the page's own entries name. */
const peopleOf = async (workspaceId: string, events: SelectAuditEvent[]) => {
  const ids = new Set(
    events.flatMap((event) => [
      event.actorType === "user" ? event.actorId : null,
      memberIdOf(event),
    ]),
  );
  ids.delete(null);
  if (!ids.size) return new Map<string, { name: string; isStaff: boolean }>();
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      role: user.role,
      memberId: member.id,
    })
    .from(user)
    .leftJoin(
      member,
      and(eq(member.userId, user.id), eq(member.organizationId, workspaceId)),
    )
    .where(inArray(user.id, [...ids] as string[]));
  return new Map(
    rows.map(({ id, name, role, memberId }) => [
      id,
      { name, isStaff: role === UserRole.ADMIN && !memberId },
    ]),
  );
};

export const listAuditLog = async ({
  workspaceId,
  before,
}: {
  workspaceId: string;
  before?: number;
}): Promise<AuditLogPage> => {
  const { events, nextCursorSequence } = await listWorkspaceAuditEvents({
    workspaceId,
    limit: PAGE_SIZE,
    cursorSequence: before,
  });
  const [people, [workspace]] = await Promise.all([
    peopleOf(workspaceId, events),
    db
      .select({ timeZone: organization.timeZone })
      .from(organization)
      .where(eq(organization.id, workspaceId)),
  ]);

  const actorOf = (event: SelectAuditEvent): AuditLogEntry["actor"] => {
    if (event.actorType !== "user") return { kind: "system", name: null };
    const person = people.get(event.actorId ?? "");
    return person?.isStaff
      ? { kind: "staff", name: null }
      : { kind: "person", name: person?.name ?? null };
  };

  return {
    entries: events.map((event) => {
      const memberId = memberIdOf(event);
      const role = event.action.startsWith("team.")
        ? teamDiffSchema.safeParse(event.diff).data?.role
        : null;
      return {
        id: event.id,
        action: event.action,
        actor: actorOf(event),
        member:
          memberId && memberId !== event.actorId
            ? (people.get(memberId)?.name ?? null)
            : null,
        role: role ?? null,
        createdAt: event.createdAt.toISOString(),
      };
    }),
    nextBefore: nextCursorSequence,
    timeZone: workspace?.timeZone ?? "UTC",
  };
};
