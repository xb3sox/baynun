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
  /**
   * Rings a staff member and, if they answer, bridges the caller to them
   * (issue #528); `audio` then ends, as the AI is off the line. The
   * bridged leg must outlive the AI session, which returns (and stops
   * billing AI minutes) right after. Resolves once the target answered or
   * gave up; should give up promptly when `signal` aborts. Optional: a bridge without it
   * sends callers straight to voicemail and a callback request.
   */
  transfer?(
    target: TransferTarget,
    options: TransferOptions,
  ): Promise<TransferResult>;
}

/** Who a live call is handed to (issue #528). */
export type TransferTarget =
  /** A staff phone, dialled out (E.164). */
  | { kind: "phone"; number: string }
  /** A staff member's browser (the dashboard's call softphone). */
  | { kind: "browser"; userId: string };

export interface TransferOptions {
  /** Short summary of the call, whispered or shown to the staff member. */
  summary: string;
  /** How long to ring before giving up. */
  timeoutMs: number;
  signal?: AbortSignal;
}

export type TransferResult =
  | { answered: true }
  | { answered: false; reason: "no_answer" | "busy" | "failed" };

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

/**
 * Proves a workspace owns a phone number before calls to it are routed
 * (issue #751). The telephony stack chosen in #481 implements it; tests use
 * `createFakeNumberVerifier`. With none configured, claims stay pending.
 */
export interface VoiceNumberVerifier {
  readonly name: string;
  /**
   * True when our own provider account holds the number FOR this workspace
   * (bought or ported for it), never merely for any workspace.
   */
  isProvisioned(
    phoneNumber: string,
    options: { workspaceId: string; provider: string },
  ): Promise<boolean>;
  /** Sends a one-time code to the number, by call or SMS. */
  sendCode(phoneNumber: string, code: string): Promise<void>;
}

let verifierOverride: VoiceNumberVerifier | null = null;

export function getVoiceNumberVerifier(): VoiceNumberVerifier | null {
  return verifierOverride;
}

/** Tests (and the #481 bridge at boot) install the verifier here. */
export function setVoiceNumberVerifier(
  verifier: VoiceNumberVerifier | null,
): void {
  verifierOverride = verifier;
}
