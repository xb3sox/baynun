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
import { WIDGET_BODY_LIMIT_BYTES } from "../abuse/body-limit";
import { getVoiceMinuteQuota } from "./metering";
import { getVoiceProviders } from "./providers";
import { toSpeakableText } from "./speakable";

import type { AudioChunk, VoiceProviders } from "./providers";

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
