/**
 * Fake speech providers and call transport (issue #526): deterministic,
 * offline stand-ins used by tests and local development, so no test ever
 * calls a paid speech provider.
 */
import type {
  AudioChunk,
  CallTransport,
  SpeechToText,
  TextToSpeech,
  TranscriptEvent,
  TransferOptions,
  TransferResult,
  TransferTarget,
  VoiceNumberVerifier,
} from "./providers";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/**
 * Speech-to-text that "hears" the text frames are made of: each audio
 * chunk is UTF-8 text. `"~"` means the caller started speaking; any other
 * chunk is one finished utterance.
 */
export function createFakeSpeechToText(): SpeechToText {
  return {
    name: "fake",
    async *transcribe(audio, options): AsyncIterable<TranscriptEvent> {
      for await (const chunk of audio) {
        if (options.signal?.aborted) return;
        const text = decoder.decode(chunk);
        if (text === FAKE_SPEECH_STARTED) {
          yield { type: "speech_started" };
          continue;
        }
        yield { type: "speech_started" };
        yield { type: "partial", text };
        yield { type: "final", text, language: options.language };
      }
    },
  };
}

/** Marks the start of caller speech in fake audio. */
export const FAKE_SPEECH_STARTED = "~";

/** Fake caller audio for an utterance (or speech start). */
export function fakeAudio(text: string): AudioChunk {
  return encoder.encode(text);
}

/**
 * Text-to-speech that yields one chunk per word (`"<lang>:<word>"`), giving
 * a pause between words so barge-in can cut a reply off mid-sentence.
 */
export function createFakeTextToSpeech(
  options: { wordDelayMs?: number } = {},
): TextToSpeech {
  const delay = options.wordDelayMs ?? 0;
  return {
    name: "fake",
    async *synthesize(text, { language, signal }) {
      for (const word of text.split(/\s+/).filter(Boolean)) {
        if (signal?.aborted) return;
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        if (signal?.aborted) return;
        yield encoder.encode(`${language}:${word}`);
      }
    },
  };
}

/** A call driven by the test: push caller audio, read what was played. */
export interface FakeCallTransport extends CallTransport {
  /** Sends caller audio (text, see `createFakeSpeechToText`). */
  say(text: string): void;
  /** The caller hangs up: the audio stream ends. */
  hangUpCaller(): void;
  readonly played: string[];
  readonly clears: number;
  readonly hungUp: boolean;
  /** Resolves once agent audio containing `text` has been played. */
  waitForPlayed(text: string): Promise<void>;
  /** Transfers asked for, in order (issue #528). */
  readonly transfers: Array<{ target: TransferTarget; summary: string }>;
}

export interface FakeCallTransportOptions {
  /**
   * How each transfer ends (issue #528); omit for a bridge that cannot
   * transfer. An answered transfer takes the caller off the AI's line.
   */
  answerTransfer?: (
    target: TransferTarget,
  ) => TransferResult | Promise<TransferResult>;
}

export function createFakeCallTransport(
  options: FakeCallTransportOptions = {},
): FakeCallTransport {
  const queue: AudioChunk[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const played: string[] = [];
  const watchers: Array<{ text: string; resolve: () => void }> = [];
  let clears = 0;
  let hungUp = false;
  const transfers: Array<{ target: TransferTarget; summary: string }> = [];
  const answerTransfer = options.answerTransfer;

  const notify = () => {
    wake?.();
    wake = null;
  };

  async function* audio(): AsyncIterable<AudioChunk> {
    while (true) {
      const next = queue.shift();
      if (next) {
        yield next;
        continue;
      }
      if (ended) return;
      await new Promise<void>((r) => (wake = r));
    }
  }

  return {
    audio: audio(),
    play(chunk) {
      const text = decoder.decode(chunk);
      played.push(text);
      for (const w of watchers.splice(0)) {
        if (played.join(" ").includes(w.text)) w.resolve();
        else watchers.push(w);
      }
    },
    clearPlayback() {
      clears += 1;
    },
    hangup() {
      hungUp = true;
      ended = true;
      notify();
    },
    say(text) {
      queue.push(fakeAudio(text));
      notify();
    },
    hangUpCaller() {
      ended = true;
      notify();
    },
    get played() {
      return played;
    },
    get clears() {
      return clears;
    },
    get hungUp() {
      return hungUp;
    },
    waitForPlayed(text) {
      if (played.join(" ").includes(text)) return Promise.resolve();
      return new Promise((resolve) => watchers.push({ text, resolve }));
    },
    get transfers() {
      return transfers;
    },
    ...(answerTransfer && {
      async transfer(
        target: TransferTarget,
        { summary }: TransferOptions,
      ): Promise<TransferResult> {
        transfers.push({ target, summary });
        const result = await answerTransfer(target);
        if (result.answered) {
          // Bridged to the staff member: the AI no longer hears the caller.
          ended = true;
          notify();
        }
        return result;
      },
    }),
  };
}

export interface FakeNumberVerifier extends VoiceNumberVerifier {
  /** Marks a number as held on our provider account for a workspace. */
  provision(phoneNumber: string, workspaceId: string): void;
  /** Every code "sent", oldest first. */
  readonly sent: Array<{ phoneNumber: string; code: string }>;
  lastCodeFor(phoneNumber: string): string | undefined;
}

/** Number ownership checks that record codes instead of calling or texting (#751). */
export function createFakeNumberVerifier(): FakeNumberVerifier {
  // Number → the workspace it is provisioned for.
  const provisioned = new Map<string, string>();
  const sent: Array<{ phoneNumber: string; code: string }> = [];
  const lastCode = new Map<string, string>();
  return {
    name: "fake",
    sent,
    provision: (phoneNumber, workspaceId) => {
      provisioned.set(phoneNumber, workspaceId);
    },
    lastCodeFor: (phoneNumber) => lastCode.get(phoneNumber),
    isProvisioned: async (phoneNumber, { workspaceId }) =>
      provisioned.get(phoneNumber) === workspaceId,
    sendCode: async (phoneNumber, code) => {
      sent.push({ phoneNumber, code });
      lastCode.set(phoneNumber, code);
    },
  };
}
