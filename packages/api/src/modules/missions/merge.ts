/**
 * Mission rows of two contacts that merge. A person who declined, opted out
 * or was stopped under one contact is not asked again under the other.
 */
import { and, asc, eq, gt, inArray, isNull, or, sql } from "@workspace/db";
import {
  conversation,
  message,
  mission,
  missionContact,
} from "@workspace/db/schema";

import { LATE_REPLIES_SINCE, missionTargetId } from "./service";

import type { AuditTx } from "../audit/service";

type MissionContactRow = typeof missionContact.$inferSelect;

/**
 * Which row stays when one mission had both contacts: a no first, as only
 * this row (or the skip for one) records it, while an opt-out has its own
 * list. Then any other end before a follow-up still open, and that before a
 * skip: the merge usually removes its reason (no phone, no chat, another
 * mission).
 */
const PRECEDENCE: readonly (
  | MissionContactRow["status"]
  | "contact_declined"
)[] = [
  "declined",
  "contact_declined",
  "opted_out",
  "goal_reached",
  "stopped",
  "limit_reached",
  "awaiting_approval",
  "active",
  "skipped",
];

const rankOf = (row: MissionContactRow) =>
  PRECEDENCE.indexOf(
    row.status === "skipped" && row.statusReason === "contact_declined"
      ? "contact_declined"
      : row.status,
  );

const isOpen = (row: MissionContactRow) =>
  row.status === "active" || row.status === "awaiting_approval";

const latest = (a: Date | null, b: Date | null) =>
  a && b && a > b ? a : (b ?? a);

/** The first of the dates; null (nothing judged yet) before any. */
const earliest = (dates: (Date | null)[]) =>
  dates.reduce((a, b) => (a && b ? (a < b ? a : b) : null));

/** Rows with a customer message newer than what was judged. */
async function rowsWithReply(tx: AuditTx, rows: MissionContactRow[]) {
  if (rows.length === 0) return new Set<string>();
  const waiting = await tx
    .selectDistinct({ id: missionContact.id })
    .from(missionContact)
    .innerJoin(mission, eq(mission.id, missionContact.missionId))
    .innerJoin(
      conversation,
      and(
        eq(conversation.workspaceId, missionContact.workspaceId),
        eq(conversation.contactId, missionContact.contactId),
        sql`${conversation.channel}::text = ${mission.channel}::text`,
        // `<channel>:<number, bot or Page>:<person>`
        sql`split_part(${conversation.visitorId}, ':', 2) = coalesce(${mission.connectionId}, ${mission.telegramChannelId}, ${mission.metaChannelId})`,
      ),
    )
    .innerJoin(message, eq(message.conversationId, conversation.id))
    .where(
      and(
        inArray(
          missionContact.id,
          rows.map((row) => row.id),
        ),
        eq(message.senderType, "visitor"),
        or(
          isNull(missionContact.evaluatedAt),
          sql`date_trunc('milliseconds', ${message.createdAt}) > ${missionContact.evaluatedAt}`,
        ),
      ),
    );
  return new Set(waiting.map((row) => row.id));
}

/**
 * Up to where a new mission takes the person's replies on one number, bot or
 * Page as read, given the rows there of the two contacts: the latest judged,
 * unless a reply to one of them still waits (its mission had ended, #1120).
 */
function readUntil(
  rows: MissionContactRow[],
  waiting: ReadonlySet<string>,
): { at: Date; isWaiting: boolean } | null {
  const byContact = new Map<string, MissionContactRow[]>();
  for (const row of rows.filter((one) => one.evaluatedAt)) {
    byContact.set(row.contactId, [
      ...(byContact.get(row.contactId) ?? []),
      row,
    ]);
  }
  const last = [...byContact.values()].map((own) => {
    const newest = own.reduce((a, b) =>
      a.evaluatedAt! >= b.evaluatedAt! ? a : b,
    );
    return {
      at: newest.evaluatedAt!,
      isWaiting: waiting.has(newest.id) && own.some((one) => one.attempts > 0),
    };
  });
  const unread = last.filter((one) => one.isWaiting);
  if (unread.length === 0) {
    const at = last.reduce<Date | null>((a, b) => latest(a, b.at), null);
    return at && { at, isWaiting: false };
  }
  const at = earliest(unread.map((one) => one.at))!;
  return {
    at: at > LATE_REPLIES_SINCE ? at : LATE_REPLIES_SINCE,
    isWaiting: true,
  };
}

const NO_DRAFT = {
  draftKind: null,
  draftText: null,
  draftApproved: false,
} as const;

/**
 * Moves the source's mission rows to the target, both contacts locked by the
 * caller and their chats not moved yet. A mission that had both keeps one row
 * (see `PRECEDENCE`) with the messages of the two, and counts one contact
 * less. Of the follow-ups then open on one number, bot or Page, one goes on
 * (the target's own first), as when a mission starts. It takes over what the
 * others had not judged yet, so no reply is lost or waits longer. A reply that
 * came after a mission ended stays unread for the next one (#1120).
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
  const targetOf = new Map(
    missions.map((row) => [row.id, `${row.channel}:${missionTargetId(row)}`]),
  );
  const running = new Set(
    missions.filter((row) => row.status === "running").map((row) => row.id),
  );
  const waiting = await rowsWithReply(tx, rows);
  const kept = new Map(
    rows
      .filter((row) => row.contactId === targetId)
      .map((row) => [row.missionId, row]),
  );
  /** The open rows each row left now stands for, itself included. */
  const covers = new Map<string, MissionContactRow[]>();
  const changed = new Set<string>();

  for (const row of rows.filter((one) => one.contactId === sourceId)) {
    const twin = kept.get(row.missionId);
    const [winner, loser] =
      twin && rankOf(twin) <= rankOf(row) ? [twin, row] : [row, twin];
    if (loser) {
      await tx.delete(missionContact).where(eq(missionContact.id, loser.id));
      await tx
        .update(mission)
        .set({ contactCount: sql`greatest(${mission.contactCount} - 1, 0)` })
        .where(eq(mission.id, row.missionId));
    }
    covers.set(winner.id, loser ? [winner, loser].filter(isOpen) : [winner]);
    changed.add(winner.id);
    kept.set(row.missionId, {
      ...winner,
      attempts: winner.attempts + (loser?.attempts ?? 0),
      lastSentAt: latest(winner.lastSentAt, loser?.lastSentAt ?? null),
    });
  }

  const wasOpenOnTarget = (row: MissionContactRow) =>
    rows.some(
      (one) =>
        one.missionId === row.missionId &&
        one.contactId === targetId &&
        isOpen(one),
    );
  const left = [...kept.values()];
  const goesOn = new Map<string, MissionContactRow>();
  const ended = new Set<string>();
  for (const row of [
    ...left.filter(wasOpenOnTarget),
    ...left.filter((one) => !wasOpenOnTarget(one)),
  ]) {
    const place = targetOf.get(row.missionId);
    if (!isOpen(row) || !running.has(row.missionId) || !place) continue;
    const other = goesOn.get(place);
    if (!other) {
      goesOn.set(place, row);
      continue;
    }
    ended.add(row.id);
    changed.add(row.id);
    changed.add(other.id);
    covers.set(other.id, [
      ...(covers.get(other.id) ?? [other]),
      ...(covers.get(row.id) ?? [row]),
    ]);
  }

  for (const row of left.filter((one) => changed.has(one.id))) {
    const open = isOpen(row) ? (covers.get(row.id) ?? [row]) : [];
    const unjudged = open.filter((one) => waiting.has(one.id));
    // A reply is judged when it was due. Without one the longer wait of the
    // mission's own rows holds.
    const due =
      unjudged.length > 0
        ? Math.min(...unjudged.map((one) => one.nextActionAt.getTime()))
        : Math.max(
            row.nextActionAt.getTime(),
            ...open
              .filter((one) => one.missionId === row.missionId)
              .map((one) => one.nextActionAt.getTime()),
          );
    await tx
      .update(missionContact)
      .set({
        contactId: targetId,
        attempts: row.attempts,
        lastSentAt: row.lastSentAt,
        // Moved, so a worker pass that read the row before the merge does not
        // write what it decided about the deleted contact.
        nextActionAt: new Date(
          due === row.nextActionAt.getTime() ? due + 1 : due,
        ),
        ...(open.length > 0
          ? { evaluatedAt: earliest(open.map((one) => one.evaluatedAt)) }
          : {}),
        // As when a reply arrives: it is judged before the draft may go out.
        ...(unjudged.length > 0 ? { status: "active", ...NO_DRAFT } : {}),
        ...(ended.has(row.id)
          ? {
              status: row.attempts === 0 ? "skipped" : "stopped",
              statusReason: "in_other_mission",
              ...NO_DRAFT,
              completedAt: new Date(),
            }
          : {}),
      })
      .where(eq(missionContact.id, row.id));
  }

  // A reply that waits after its mission ended is read before the next
  // message, by a mission still open here or by the next one.
  for (const place of new Set(targetOf.values())) {
    const here = (row: MissionContactRow) =>
      targetOf.get(row.missionId) === place;
    const read = readUntil(rows.filter(here), waiting);
    if (!read) continue;
    const goesOnHere = (row: MissionContactRow) =>
      isOpen(row) && !ended.has(row.id);
    const over = left.filter((row) => here(row) && !goesOnHere(row));
    const open = left.filter((row) => here(row) && goesOnHere(row));
    if (over.length > 0) {
      await tx
        .update(missionContact)
        .set({ evaluatedAt: read.at })
        .where(
          inArray(
            missionContact.id,
            over.map((row) => row.id),
          ),
        );
    }
    if (read.isWaiting && open.length > 0) {
      await tx
        .update(missionContact)
        .set({
          evaluatedAt: read.at,
          // Moved, as above: a pass that read the row before does not send.
          nextActionAt: sql`${missionContact.nextActionAt} + interval '1 millisecond'`,
        })
        .where(
          and(
            inArray(
              missionContact.id,
              open.map((row) => row.id),
            ),
            gt(missionContact.evaluatedAt, read.at),
          ),
        );
    }
  }
}
