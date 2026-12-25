/**
 * Mission rows of two contacts that merge. A person who declined, opted out
 * or was stopped under one contact is not asked again under the other.
 */
import { and, asc, eq, inArray, sql } from "@workspace/db";
import { mission, missionContact } from "@workspace/db/schema";

import { missionTargetId } from "./service";

import type { AuditTx } from "../audit/service";

type MissionContactRow = typeof missionContact.$inferSelect;

/**
 * Which row stays when one mission had both contacts: any end before a
 * follow-up still open. A decline first: only this row records it, while an
 * opt-out has its own list.
 */
const PRECEDENCE: readonly MissionContactRow["status"][] = [
  "declined",
  "opted_out",
  "stopped",
  "goal_reached",
  "limit_reached",
  "skipped",
  "awaiting_approval",
  "active",
];

const isOpen = (row: MissionContactRow) =>
  row.status === "active" || row.status === "awaiting_approval";

const latest = (a: Date | null, b: Date | null) =>
  a && b && a > b ? a : (b ?? a);

/**
 * Moves the source's mission rows to the target, both contacts locked by the
 * caller. A mission that had both keeps one row (see `PRECEDENCE`) with the
 * messages of the two, and counts one contact less. A follow-up still open
 * ends when the target already has one in another mission on the same number,
 * bot or Page, as when a mission starts.
 */
export async function moveMissionContacts(
  tx: AuditTx,
  ids: { workspaceId: string; targetId: string; sourceId: string },
): Promise<void> {
  const { workspaceId, targetId, sourceId } = ids;
  const ofBoth = and(
    eq(missionContact.workspaceId, workspaceId),
    inArray(missionContact.contactId, [targetId, sourceId]),
  );
  // The missions before their rows, as a cancel locks them.
  const missions = await tx
    .select()
    .from(mission)
    .where(
      and(
        eq(mission.workspaceId, workspaceId),
        inArray(
          mission.id,
          tx
            .select({ id: missionContact.missionId })
            .from(missionContact)
            .where(ofBoth),
        ),
      ),
    )
    .orderBy(asc(mission.id))
    .for("update");
  const rows = await tx
    .select()
    .from(missionContact)
    .where(ofBoth)
    .orderBy(asc(missionContact.id))
    .for("update");
  const placeOf = new Map(
    missions
      .filter((row) => row.status === "running")
      .map((row) => [row.id, `${row.channel}:${missionTargetId(row)}`]),
  );
  const kept = new Map(
    rows
      .filter((row) => row.contactId === targetId)
      .map((row) => [row.missionId, row]),
  );
  const moving = rows.filter((row) => row.contactId === sourceId);

  // Missions that had both first: which follow-ups are left decides the rest.
  for (const row of [
    ...moving.filter((one) => kept.has(one.missionId)),
    ...moving.filter((one) => !kept.has(one.missionId)),
  ]) {
    const twin = kept.get(row.missionId);
    const [winner, loser] =
      twin && PRECEDENCE.indexOf(twin.status) <= PRECEDENCE.indexOf(row.status)
        ? [twin, row]
        : [row, twin];
    if (loser) {
      await tx.delete(missionContact).where(eq(missionContact.id, loser.id));
      await tx
        .update(mission)
        .set({ contactCount: sql`greatest(${mission.contactCount} - 1, 0)` })
        .where(eq(mission.id, row.missionId));
    }
    const place = placeOf.get(row.missionId);
    const isFollowedElsewhere =
      !twin &&
      isOpen(row) &&
      place !== undefined &&
      [...kept.values()].some(
        (other) => isOpen(other) && placeOf.get(other.missionId) === place,
      );
    kept.set(row.missionId, winner);
    const due = latest(winner.nextActionAt, loser?.nextActionAt ?? null);
    await tx
      .update(missionContact)
      .set({
        contactId: targetId,
        attempts: winner.attempts + (loser?.attempts ?? 0),
        lastSentAt: latest(winner.lastSentAt, loser?.lastSentAt ?? null),
        // Moved, so a worker pass that read the row before the merge does not
        // write what it decided about the deleted contact.
        nextActionAt: new Date((due ?? winner.nextActionAt).getTime() + 1),
        ...(isFollowedElsewhere
          ? {
              status: row.attempts === 0 ? "skipped" : "stopped",
              statusReason: "in_other_mission",
              draftKind: null,
              draftText: null,
              draftApproved: false,
              completedAt: new Date(),
            }
          : {}),
      })
      .where(eq(missionContact.id, winner.id));
  }
}
