/**
 * Ends a phone call's record once (issue #526): status, duration, billed
 * minutes and a system event in its thread. Its own module, free of the
 * chat pipeline, so the worker (outbound campaigns, #530) can end calls
 * without loading it; `service.ts` re-exports it.
 */
import { and, eq, isNull, sql } from "@workspace/db";
import { conversation, message, voiceCall } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { billedVoiceMinutes } from "./metering";

type VoiceCallRow = typeof voiceCall.$inferSelect;

/** English, stored like other system events; the inbox localizes it. */
function callEndedText(status: VoiceCallRow["status"], seconds: number) {
  const mm = Math.floor(seconds / 60);
  const ss = String(seconds % 60).padStart(2, "0");
  return status === "completed"
    ? `Call ended after ${mm}:${ss}.`
    : `Call failed after ${mm}:${ss}.`;
}

/**
 * Ends a call once: duration from answer to now, minutes billed (rounded
 * up), and a system event in its thread. A second end is a no-op.
 */
export async function endInboundCall(
  callId: string,
  outcome: { status: "completed" | "failed"; reason?: string },
  now: Date = new Date(),
): Promise<VoiceCallRow | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(voiceCall)
      .where(and(eq(voiceCall.id, callId), isNull(voiceCall.endedAt)))
      .for("update")
      .limit(1);
    if (!current) return null;
    const answeredAt = current.answeredAt ?? now;
    // Every started second counts, so an answered call bills a minute.
    const durationSeconds = Math.max(
      0,
      Math.ceil((now.getTime() - answeredAt.getTime()) / 1000),
    );
    const [row] = await tx
      .update(voiceCall)
      .set({
        status: outcome.status,
        endReason: outcome.reason ?? null,
        endedAt: now,
        durationSeconds,
        billedMinutes: billedVoiceMinutes(durationSeconds),
      })
      .where(eq(voiceCall.id, callId))
      .returning();
    if (!row) return null;
    if (row.conversationId) {
      await tx.insert(message).values({
        conversationId: row.conversationId,
        senderType: "system",
        content: callEndedText(row.status, durationSeconds),
        metadata: {
          voiceCall: {
            callId: row.id,
            status: row.status,
            durationSeconds,
          },
        },
        createdAt: sql`clock_timestamp()`,
      });
      await tx
        .update(conversation)
        .set({ lastMessageAt: now })
        .where(eq(conversation.id, row.conversationId));
    }
    return row;
  });
}
