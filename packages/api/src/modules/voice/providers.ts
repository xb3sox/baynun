/**
 * Voice provider contracts (issue #526), shared by inbound calls and the
 * voice features built on them (#527–#530). Speech-to-text, text-to-speech
 * and the call's audio transport are interfaces: the stack chosen in #481
 * plugs in behind them, and tests use the fakes in `fake.ts`. CI never
 * reaches a real (paid) provider.
 */

/** Raw audio frames, in the transport's own encoding. */
export type AudioChunk = Uint8Array;

/** What speech-to-text reports while the caller speaks. */
export type TranscriptEvent =
  /** The caller started speaking (voice activity): used for barge-in. */
  | { type: "speech_started" }
  /** A partial guess of the utterance so far; may change. */
  | { type: "partial"; text: string }
  /** The caller finished an utterance (endpointing). */
  | { type: "final"; text: string; language?: string };

export interface SpeechToText {
  readonly name: string;
  /** Streams transcript events for the caller's audio until it ends. */
  transcribe(
    audio: AsyncIterable<AudioChunk>,
    options: {
      language: string;
      signal?: AbortSignal;
      /** Container of the audio (e.g. "audio/webm"); the transport's own when absent. */
      mimeType?: string;
    },
  ): AsyncIterable<TranscriptEvent>;
}

export interface TextToSpeech {
  readonly name: string;
  /** Streams audio for `text`; stops early when `signal` aborts. */
  synthesize(
    text: string,
    options: {
      language: string;
      signal?: AbortSignal;
      /** Audio format to return (e.g. "audio/mpeg"); the transport's own when absent. */
      mimeType?: string;
    },
  ): AsyncIterable<AudioChunk>;
}

/** One live call's audio, as the telephony bridge exposes it. */
export interface CallTransport {
  /** The caller's audio; ends when the caller hangs up. */
  readonly audio: AsyncIterable<AudioChunk>;
  /** Queues agent audio to the caller. */
  play(chunk: AudioChunk): void | Promise<void>;
  /** Drops queued agent audio at once (barge-in). */
  clearPlayback(): void | Promise<void>;
  /** Ends the call from our side. */
  hangup(): void | Promise<void>;
}

export interface VoiceProviders {
  stt: SpeechToText;
  tts: TextToSpeech;
}

let override: VoiceProviders | null = null;

/**
 * The deployment's speech providers; null while none is configured (the
 * stack is chosen in #481), so calls are refused instead of answered badly.
 */
export function getVoiceProviders(): VoiceProviders | null {
  return override;
}

/** Tests (and the #481 bridge at boot) install providers here. */
export function setVoiceProviders(providers: VoiceProviders | null): void {
  override = providers;
}
