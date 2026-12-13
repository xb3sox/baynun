/**
 * Call recordings (issue #529).
 *
 * Off by default, per number. When an admin turns it on, every answered
 * call first plays `RECORDING_NOTICE` in full and only then starts the
 * recorder, so no audio is kept before the caller was told (the strictest
 * reading of PDPL until #481 records the final position). The transcript
 * needs no extra storage: each turn is already a message of the call's
 * thread.
 *
 * A recording is stored like a chat attachment: one `message_attachment`
 * on the call's "call ended" event, under the conversation's folder
 * (`workspaces/<ws>/conversations/<conv>/recordings/`). Retention (#76),
 * contact erase and workspace erase therefore delete it with the thread,
 * and the inbox gets a signed, short-lived link like any other attachment.
 */
import { createHash } from "node:crypto";

import { and, eq, sql } from "@workspace/db";
import {
  conversation,
  message,
  messageAttachment,
  voiceNumber,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";
import { deleteObject } from "@workspace/storage/server";

import { recordAuditEvent } from "../audit/service";
import { assertWorkspaceStorageQuota } from "../billing/entitlements";
import { conversationStoragePrefix } from "../privacy/storage";
import { uploadRecording } from "./recording-storage";

import type { CallTransport, VoiceProviders } from "./providers";
import type { VoiceActor, VoiceCallRow, VoiceNumberRow } from "./service";

/** A finished recording, as the telephony stack hands it over. */
export interface CallRecording {
  audio: Uint8Array;
  mimeType: string;
}

/**
 * Records one call's audio (both sides). The bridge chosen in #481 provides
 * it (e.g. a media-server egress); tests use `fake-recorder.ts`.
 */
export interface CallRecorder {
  start(): void | Promise<void>;
  /** The recording, or null when nothing was recorded. */
  stop(): Promise<CallRecording | null>;
}

/**
 * A transport that can confirm playback: `drain` resolves once every queued
 * chunk has been played to the caller. `play` only queues, so a call is
 * recorded only on a transport that has it (the notice must be heard).
 */
export interface PlaybackDrain {
  drain(): Promise<void>;
}

export function canConfirmPlayback(
  transport: object,
): transport is PlaybackDrain {
  return typeof (transport as Partial<PlaybackDrain>).drain === "function";
}

/** A recorder that does not stop in time is treated as "nothing recorded". */
export const RECORDER_STOP_TIMEOUT_MS = 15_000;

/** Spoken before recording starts. */
export const RECORDING_NOTICE = {
  ar: "تنبيه: هذه المكالمة مسجلة لأغراض الجودة والخدمة.",
  en: "Please note: this call is recorded for quality and service.",
} as const;

/** Audio types kept, with their file extension. */
const RECORDING_TYPES: Readonly<Record<string, string>> = {
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/webm": "webm",
  "audio/mp4": "m4a",
};

/** A 30-minute call in 16-bit 8 kHz WAV is ~29 MB. */
export const MAX_RECORDING_BYTES = 50 * 1024 * 1024;

export function recordingNoticeOf(language: string): string {
  return language.startsWith("en") ? RECORDING_NOTICE.en : RECORDING_NOTICE.ar;
}

/** True when the call's number records calls. */
export async function isCallRecordingOn(call: VoiceCallRow): Promise<boolean> {
  if (!call.voiceNumberId) return false;
  const [row] = await db
    .select({ recordCalls: voiceNumber.recordCalls })
    .from(voiceNumber)
    .where(
      and(
        eq(voiceNumber.id, call.voiceNumberId),
        eq(voiceNumber.workspaceId, call.workspaceId),
      ),
    )
    .limit(1);
  return row?.recordCalls === true;
}

/**
 * Speaks the recording notice and waits until it has been played. It runs
 * before the voice session, so no barge-in can clear it.
 */
export async function playRecordingNotice(input: {
  providers: VoiceProviders;
  transport: CallTransport & PlaybackDrain;
  language: string;
  signal?: AbortSignal;
}): Promise<void> {
  for await (const chunk of input.providers.tts.synthesize(
    recordingNoticeOf(input.language),
    { language: input.language, signal: input.signal },
  )) {
    if (input.signal?.aborted) return;
    await input.transport.play(chunk);
  }
  await untilAborted(input.transport.drain(), input.signal);
}

/** Settles with `task`, or as soon as `signal` aborts. */
async function untilAborted(
  task: Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) return task;
  if (signal.aborted) return;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<void>((resolve) => {
    onAbort = resolve;
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([task, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** Stops the recorder, giving up (null) after `timeoutMs`. */
export async function stopRecorder(
  recorder: CallRecorder,
  timeoutMs: number = RECORDER_STOP_TIMEOUT_MS,
): Promise<CallRecording | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([recorder.stop(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Turns call recording on or off for one of the workspace's numbers. */
export async function setVoiceNumberRecording(
  actor: VoiceActor,
  numberId: string,
  recordCalls: boolean,
): Promise<VoiceNumberRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(voiceNumber)
      .where(
        and(
          eq(voiceNumber.id, numberId),
          eq(voiceNumber.workspaceId, actor.workspaceId),
        ),
      )
      .for("update")
      .limit(1);
    if (!current) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Phone number not found",
      });
    }
    if (current.recordCalls === recordCalls) return current;
    const [row] = await tx
      .update(voiceNumber)
      .set({ recordCalls })
      .where(eq(voiceNumber.id, current.id))
      .returning();
    await recordAuditEvent(
      {
        workspaceId: actor.workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: "voice.recording_updated",
        resourceType: "voice_number",
        resourceId: current.id,
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
        diff: { from: current.recordCalls, to: recordCalls },
      },
      tx,
    );
    return row ?? current;
  });
}

/**
 * Stores a finished call's recording on its "call ended" event. Returns the
 * attachment id, or null when it was not kept (unknown type, too large,
 * storage quota reached, or the thread is gone).
 */
export async function storeCallRecording(
  call: VoiceCallRow,
  recording: CallRecording,
): Promise<string | null> {
  const conversationId = call.conversationId;
  const ext = RECORDING_TYPES[recording.mimeType];
  const sizeBytes = recording.audio.byteLength;
  const skip = (reason: string) => {
    logger.warn({ callId: call.id, reason }, "Call recording not stored");
    return null;
  };
  if (!conversationId) return skip("no_thread");
  if (!ext) return skip("unsupported_type");
  if (sizeBytes === 0 || sizeBytes > MAX_RECORDING_BYTES) {
    return skip("size");
  }

  // The thread and its "call ended" event, both the call's workspace's.
  const [target] = await db
    .select({ agentId: conversation.agentId, messageId: message.id })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(conversation.workspaceId, call.workspaceId),
        eq(message.senderType, "system"),
        sql`${message.metadata} -> 'voiceCall' ->> 'callId' = ${call.id}`,
      ),
    )
    .limit(1);
  if (!target) return skip("no_thread");

  try {
    await assertWorkspaceStorageQuota(call.workspaceId, sizeBytes);
  } catch {
    return skip("storage_quota");
  }

  const attachmentId = generateId();
  // Built from server-side ids only: always inside this workspace's folder.
  const storagePath = `${conversationStoragePrefix(call.workspaceId, conversationId)}recordings/${attachmentId}.${ext}`;
  await uploadRecording(storagePath, recording.mimeType, recording.audio);
  try {
    await db.transaction(async (tx) => {
      await tx.insert(messageAttachment).values({
        id: attachmentId,
        workspaceId: call.workspaceId,
        agentId: target.agentId,
        conversationId,
        messageId: target.messageId,
        filename: `call-recording.${ext}`,
        mimeType: recording.mimeType,
        sizeBytes,
        sha256: createHash("sha256").update(recording.audio).digest("hex"),
        storagePath,
      });
      await recordAuditEvent(
        {
          workspaceId: call.workspaceId,
          actorType: "system",
          actorId: null,
          action: "voice.call_recorded",
          resourceType: "message_attachment",
          resourceId: attachmentId,
          diff: { callId: call.id, conversationId, sizeBytes },
        },
        tx,
      );
    });
  } catch (error) {
    // The thread was erased meanwhile: do not leave the file behind.
    await deleteObject({ path: storagePath }).catch(() => undefined);
    throw error;
  }
  return attachmentId;
}
