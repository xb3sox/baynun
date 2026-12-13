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
import { resolveWorkspaceEntitlements } from "../billing/entitlements";
import { getVoiceProviders } from "./providers";
import { toSpeakableText } from "./speakable";

import type { AudioChunk, VoiceProviders } from "./providers";

/** Largest recorded utterance accepted (about a minute of compressed audio). */
export const MAX_WEB_UTTERANCE_BYTES = 1024 * 1024;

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
 * workspace's plan includes call minutes.
 */
export async function isWebVoiceAvailable(
  workspaceId: string,
): Promise<boolean> {
  if (!getVoiceProviders()) return false;
  const { limits } = await resolveWorkspaceEntitlements(workspaceId);
  return limits.maxMonthlyVoiceMinutes > 0;
}

async function* once(chunk: AudioChunk): AsyncIterable<AudioChunk> {
  yield chunk;
}

/** The visitor's words in one recorded utterance; empty when none heard. */
export async function transcribeWebUtterance(
  providers: VoiceProviders,
  audio: AudioChunk,
  options: { language: string; signal?: AbortSignal },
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
  const chunks = providers.tts.synthesize(speakable, options);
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
