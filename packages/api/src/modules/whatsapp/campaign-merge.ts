/**
 * Campaign places of two contacts that merge (#1123): the person keeps their
 * place, and gets no campaign twice.
 */
import { and, asc, eq, inArray } from "@workspace/db";
import { whatsappCampaignRecipient } from "@workspace/db/schema";

import type { AuditTx } from "../audit/service";

type RecipientRow = typeof whatsappCampaignRecipient.$inferSelect;

/**
 * Which row stays when one campaign had both contacts: the one that was sent,
 * then the one still to send, as the merge may remove the reason for a skip
 * (no phone). An opt-out moves with its contact and is read before a send.
 */
const PRECEDENCE: readonly RecipientRow["status"][] = [
  "queued",
  "pending",
  "skipped",
];

const rankOf = (row: RecipientRow) => PRECEDENCE.indexOf(row.status);

/**
 * Moves the source's recipient rows to the target, both contacts locked by the
 * caller. The campaign rows are left alone: a campaign holds its own while it
 * locks its contacts.
 */
export async function moveCampaignRecipients(
  tx: AuditTx,
  ids: { workspaceId: string; targetId: string; sourceId: string },
): Promise<void> {
  const { workspaceId, targetId, sourceId } = ids;
  const r = whatsappCampaignRecipient;
  const rows = await tx
    .select()
    .from(r)
    .where(
      and(
        eq(r.workspaceId, workspaceId),
        inArray(r.contactId, [targetId, sourceId]),
      ),
    )
    .orderBy(asc(r.id))
    .for("update");
  const targetRows = new Map(
    rows
      .filter((row) => row.contactId === targetId)
      .map((row) => [row.campaignId, row]),
  );
  const moved: string[] = [];
  const dropped: string[] = [];
  for (const row of rows.filter((one) => one.contactId === sourceId)) {
    const twin = targetRows.get(row.campaignId);
    if (twin && rankOf(twin) <= rankOf(row)) continue;
    if (twin) dropped.push(twin.id);
    moved.push(row.id);
  }
  // First: a campaign has one row per contact. What stays with the source is
  // deleted with it.
  if (dropped.length > 0) await tx.delete(r).where(inArray(r.id, dropped));
  if (moved.length > 0) {
    await tx.update(r).set({ contactId: targetId }).where(inArray(r.id, moved));
  }
}
