/**
 * Web calls from the chat widget (issue #527). A visitor talks to the agent
 * in turns over plain HTTP, so it works on any host and mobile browser:
 *
 *   recorded utterance → `transcribeWebUtterance` → text sent as a normal
 *   widget chat turn (same agent, knowledge, tools and limits as text and
 *   phone calls) → `synthesizeWebReply` speaks the stored reply.
 *
 * Speech runs through the shared providers (#526); none is configured until
 * #481, and then the widget hides its call button.
 */
import { and, eq, isNull, lt, sql } from "@workspace/db";
import { voiceCall } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { WIDGET_BODY_LIMIT_BYTES } from "../abuse/body-limit";
import { getVoiceMinuteQuota } from "./metering";
import { getVoiceProviders } from "./providers";
import { endInboundCall, MAX_CALL_MINUTES } from "./service";
import { toSpeakableText } from "./speakable";

import type { AudioChunk, VoiceProviders } from "./providers";
import type { VoiceCallRow } from "./service";

/**
 * Largest recorded utterance: the widget body cap, enforced on the stream by
 * `requestBodyLimit` (about two minutes at the widget's 32 kbps).
 */
export const MAX_WEB_UTTERANCE_BYTES = WIDGET_BODY_LIMIT_BYTES;

/** Recording containers browsers produce (MediaRecorder): Opus or AAC. */
export const WEB_UTTERANCE_TYPES = ["audio/webm", "audio/ogg", "audio/mp4"];

/** Longest reply spoken, in characters, so one turn cannot run up the bill. */
const MAX_SPOKEN_CHARS = 1_500;

/** Media type of the audio the speech stack (#481) streams to browsers. */
export const WEB_VOICE_AUDIO_TYPE = "audio/mpeg";

/** BCP-47 speech language for a widget language, else the agent's. */
export function webVoiceLanguage(
  widgetLang: string | undefined,
  agentLanguage: string,
): string {
  if (widgetLang === "ar") return "ar-SA";
  if (widgetLang === "en") return "en-US";
  return agentLanguage;
}

/**
 * Whether the widget offers a call: speech providers are configured and the
 * workspace has plan call minutes left this month (shared with phone calls).
 */
export async function isWebVoiceAvailable(
  workspaceId: string,
): Promise<boolean> {
  if (!getVoiceProviders()) return false;
  return (await getVoiceMinuteQuota(workspaceId)).remaining > 0;
}

/** The recording's container from its Content-Type; null when unsupported. */
export function webUtteranceType(contentType: string | undefined) {
  const base = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  return WEB_UTTERANCE_TYPES.includes(base) ? base : null;
}

async function* once(chunk: AudioChunk): AsyncIterable<AudioChunk> {
  yield chunk;
}

/** The visitor's words in one recorded utterance; empty when none heard. */
export async function transcribeWebUtterance(
  providers: VoiceProviders,
  audio: AudioChunk,
  options: { language: string; mimeType: string; signal?: AbortSignal },
): Promise<string> {
  const finals: string[] = [];
  for await (const event of providers.stt.transcribe(once(audio), options)) {
    if (event.type === "final" && event.text.trim()) {
      finals.push(event.text.trim());
    }
  }
  return finals.join(" ");
}

/** Speech for a stored reply, as read aloud; null when nothing is speakable. */
export function synthesizeWebReply(
  providers: VoiceProviders,
  text: string,
  options: { language: string; signal?: AbortSignal },
): ReadableStream<AudioChunk> | null {
  const speakable = toSpeakableText(text).slice(0, MAX_SPOKEN_CHARS);
  if (!speakable) return null;
  const chunks = providers.tts.synthesize(speakable, {
    ...options,
    mimeType: WEB_VOICE_AUDIO_TYPE,
  });
  const iterator = chunks[Symbol.asyncIterator]();
  return new ReadableStream<AudioChunk>({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

// ---------------------------------------------------------------------------
// Minutes (issue #755): a web call bills plan minutes like a phone call.
// ---------------------------------------------------------------------------

/** The widget's call id: 32 hex characters, random per call. */
export const WEB_CALL_ID_PATTERN = /^[a-f0-9]{32}$/;

/** Telephony-free route marker on `voice_call` rows from the widget. */
export const WEB_CALL_PROVIDER = "web";

/**
 * A call with no turn for this long was abandoned (tab closed, network
 * gone): it ends at its last activity. The widget ends an idle call well
 * before this (about a minute of silence).
 */
export const WEB_CALL_STALE_MS = 5 * 60_000;

const minutesExhausted = () =>
  new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
    code: "voice.minutes_exhausted",
    message: "No call minutes are left this month",
  });

/** Ends the workspace's abandoned web calls, billed to their last turn. */
export async function closeStaleWebCalls(
  workspaceId: string,
  now: Date = new Date(),
): Promise<void> {
  const stale = await db
    .select({ id: voiceCall.id, updatedAt: voiceCall.updatedAt })
    .from(voiceCall)
    .where(
      and(
        eq(voiceCall.workspaceId, workspaceId),
        eq(voiceCall.provider, WEB_CALL_PROVIDER),
        eq(voiceCall.status, "in_progress"),
        lt(voiceCall.updatedAt, new Date(now.getTime() - WEB_CALL_STALE_MS)),
      ),
    );
  for (const row of stale) {
    await endInboundCall(
      row.id,
      { status: "completed", reason: "abandoned" },
      row.updatedAt,
    );
  }
}

/**
 * Meters one turn of web call `callId` before any paid speech work: the
 * first turn answers the call and reserves up to `MAX_CALL_MINUTES` of the
 * plan's minutes left (shared with phone calls, under the same lock); later
 * turns keep it alive. Refused (503) once the minutes are used up, and a
 * call past its reservation is ended.
 */
export async function meterWebCallTurn(input: {
  workspaceId: string;
  callId: string;
  conversationId?: string | null;
  now?: Date;
}): Promise<VoiceCallRow> {
  const now = input.now ?? new Date();
  await closeStaleWebCalls(input.workspaceId, now);
  const result = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`voice-minutes:${input.workspaceId}`}))`,
    );
    const [current] = await tx
      .select()
      .from(voiceCall)
      .where(
        and(
          eq(voiceCall.provider, WEB_CALL_PROVIDER),
          eq(voiceCall.providerCallId, input.callId),
        ),
      )
      .limit(1);
    if (current && current.workspaceId !== input.workspaceId) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Call not found",
      });
    }
    if (current?.endedAt) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "voice.call_ended",
        message: "This call has ended",
      });
    }
    if (!current) {
      const quota = await getVoiceMinuteQuota(input.workspaceId, now, tx);
      const allowedMinutes = Math.min(quota.remaining, MAX_CALL_MINUTES);
      if (allowedMinutes <= 0) throw minutesExhausted();
      const [row] = await tx
        .insert(voiceCall)
        .values({
          workspaceId: input.workspaceId,
          conversationId: input.conversationId ?? null,
          provider: WEB_CALL_PROVIDER,
          providerCallId: input.callId,
          fromNumber: WEB_CALL_PROVIDER,
          toNumber: WEB_CALL_PROVIDER,
          status: "in_progress",
          startedAt: now,
          answeredAt: now,
          allowedMinutes,
        })
        .returning();
      if (!row) throw new Error("Web call could not be stored");
      return { row, exhausted: false };
    }
    const answeredAt = current.answeredAt ?? current.startedAt;
    const elapsedMs = now.getTime() - answeredAt.getTime();
    if (elapsedMs >= current.allowedMinutes * 60_000) {
      return { row: current, exhausted: true };
    }
    // Activity keeps the call alive (`updatedAt`); the thread joins once known.
    const [row] = await tx
      .update(voiceCall)
      .set({
        durationSeconds: Math.max(0, Math.ceil(elapsedMs / 1000)),
        conversationId: current.conversationId ?? input.conversationId ?? null,
      })
      .where(eq(voiceCall.id, current.id))
      .returning();
    return { row: row ?? current, exhausted: false };
  });
  if (result.exhausted) {
    const answeredAt = result.row.answeredAt ?? result.row.startedAt;
    await endInboundCall(
      result.row.id,
      { status: "completed", reason: "minutes_exhausted" },
      new Date(answeredAt.getTime() + result.row.allowedMinutes * 60_000),
    );
    throw minutesExhausted();
  }
  return result.row;
}

/** Hangs up web call `callId` of this workspace; false when none is live. */
export async function endWebCall(
  workspaceId: string,
  callId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [row] = await db
    .select({ id: voiceCall.id })
    .from(voiceCall)
    .where(
      and(
        eq(voiceCall.workspaceId, workspaceId),
        eq(voiceCall.provider, WEB_CALL_PROVIDER),
        eq(voiceCall.providerCallId, callId),
        isNull(voiceCall.endedAt),
      ),
    )
    .limit(1);
  if (!row) return false;
  return !!(await endInboundCall(row.id, { status: "completed" }, now));
}
