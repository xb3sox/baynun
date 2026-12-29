/**
 * What a workspace may see of its audit log (#1076), on its settings page, in
 * the audit API and in its data export: the fields listed here and no others.
 * The stored details, IP address and user agent stay on the server: they can
 * hold a customer's words, a webhook's address or who at Baynun acted. Only
 * Baynun's own admins read the full entries (admin/organizations/router.ts).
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
  sequenceNumber: number;
  action: string;
  resourceType: string;
  resourceId: string;
  /**
   * `person` has a name while the account exists; `staff` is Baynun support,
   * without a name (`onBehalfOf` is whose account it was signed in to);
   * `system` is an automatic change.
   */
  actor: {
    kind: "person" | "staff" | "system";
    name: string | null;
    onBehalfOf: string | null;
  };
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
/** What `support` of an audit event is stored as. */
const supportDiffSchema = z.object({
  isSupport: z.literal(true),
  onBehalfOf: z.string().optional(),
});

const supportOf = (event: SelectAuditEvent) =>
  supportDiffSchema.safeParse(event.diff).data;

const memberIdOf = (event: SelectAuditEvent) =>
  event.action.startsWith("team.") && event.resourceType === "member"
    ? event.resourceId
    : null;

/** The people the entries name. */
const peopleOf = async (
  workspaceId: string,
  events: SelectAuditEvent[],
  executor: Pick<typeof db, "select">,
) => {
  const ids = new Set(
    events.flatMap((event) => [
      event.actorType === "user" ? event.actorId : null,
      supportOf(event)?.onBehalfOf ?? null,
      memberIdOf(event),
    ]),
  );
  ids.delete(null);
  if (!ids.size) return new Map<string, { name: string; isStaff: boolean }>();
  const rows = await executor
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

/** The entries as their workspace may see them. */
export const toWorkspaceEntries = async (
  workspaceId: string,
  events: SelectAuditEvent[],
  executor: Pick<typeof db, "select"> = db,
): Promise<AuditLogEntry[]> => {
  const people = await peopleOf(workspaceId, events, executor);

  const actorOf = (event: SelectAuditEvent): AuditLogEntry["actor"] => {
    if (event.actorType !== "user") {
      return { kind: "system", name: null, onBehalfOf: null };
    }
    const support = supportOf(event);
    const person = people.get(event.actorId ?? "");
    // Entries from before the mark: an admin of Baynun, not of the workspace.
    if (support || person?.isStaff) {
      return {
        kind: "staff",
        name: null,
        onBehalfOf: people.get(support?.onBehalfOf ?? "")?.name ?? null,
      };
    }
    return { kind: "person", name: person?.name ?? null, onBehalfOf: null };
  };

  return events.map((event) => {
    const memberId = memberIdOf(event);
    const isOwnChange =
      memberId === event.actorId || memberId === supportOf(event)?.onBehalfOf;
    const role = event.action.startsWith("team.")
      ? teamDiffSchema.safeParse(event.diff).data?.role
      : null;
    return {
      id: event.id,
      sequenceNumber: event.sequenceNumber,
      action: event.action,
      resourceType: event.resourceType,
      resourceId: event.resourceId,
      actor: actorOf(event),
      member:
        memberId && !isOwnChange ? (people.get(memberId)?.name ?? null) : null,
      role: role ?? null,
      createdAt: event.createdAt.toISOString(),
    };
  });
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
  const [entries, [workspace]] = await Promise.all([
    toWorkspaceEntries(workspaceId, events),
    db
      .select({ timeZone: organization.timeZone })
      .from(organization)
      .where(eq(organization.id, workspaceId)),
  ]);
  return {
    entries,
    nextBefore: nextCursorSequence,
    timeZone: workspace?.timeZone ?? "UTC",
  };
};
