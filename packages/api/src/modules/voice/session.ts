/**
 * The live loop of one voice conversation (issue #526), provider-agnostic
 * and shared by inbound calls and later voice features (#527–#530):
 *
 *   caller audio → speech-to-text → `respond` (the agent) → text-to-speech
 *   → caller
 *
 * Barge-in: when the caller starts speaking while the agent is talking, the
 * agent's speech stops at once (synthesis aborted, queued audio cleared).
 * Caller turns run one at a time, in order; a reply overtaken by a newer
 * utterance is not spoken (it is still in the transcript).
 */
import { toSpeakableText } from "./speakable";

import type { CallTransport, VoiceProviders } from "./providers";

export type VoiceSessionEvent =
  | { type: "utterance"; text: string }
  | { type: "reply"; text: string; interrupted: boolean }
  | { type: "barge_in" }
  | { type: "error"; error: unknown };

export interface VoiceSessionOptions {
  providers: VoiceProviders;
  transport: CallTransport;
  /** BCP-47 language for both directions, e.g. "ar-SA". */
  language: string;
  /** Spoken once the call is answered, before the caller speaks. */
  greeting?: string;
  /** The agent's reply to one finished caller utterance; null says nothing. */
  respond: (
    utterance: string,
    signal: AbortSignal,
    controls: VoiceSessionControls,
  ) => Promise<string | null>;
  onEvent?: (event: VoiceSessionEvent) => void;
  /** Ends the session (e.g. the plan's minutes ran out). */
  signal?: AbortSignal;
}

/** What `respond` may do besides replying (issue #528: call transfer). */
export interface VoiceSessionControls {
  /** Speaks `text` now (barge-in still applies), before the reply. */
  say(text: string): Promise<void>;
  /**
   * Ends the session after this turn. With `hangup` the call is ended;
   * without it the line is left up (a transfer took it): the session
   * returns at once and the bridged leg lives on in the transport.
   */
  end(options?: { hangup?: boolean }): void;
}

export interface VoiceSessionResult {
  turns: number;
  bargeIns: number;
}

export async function runVoiceSession(
  options: VoiceSessionOptions,
): Promise<VoiceSessionResult> {
  const { providers, transport, language } = options;
  const emit = (event: VoiceSessionEvent) => options.onEvent?.(event);
  const session = new AbortController();
  // An outside stop (minutes ran out) hangs up at once: a silent caller
  // sends no audio, so the transcript loop alone would never notice.
  const stopSession = () => {
    session.abort();
    void Promise.resolve(transport.hangup()).catch(() => undefined);
  };
  options.signal?.addEventListener("abort", stopSession, { once: true });

  // The reply being spoken, if any (a holder: closures reassign it).
  const live: { speaking: AbortController | null } = { speaking: null };
  let latestTurn = 0;
  let turns = 0;
  let bargeIns = 0;
  let chain: Promise<void> = Promise.resolve();

  const speak = async (raw: string): Promise<void> => {
    const text = toSpeakableText(raw);
    if (!text || session.signal.aborted) return;
    const controller = new AbortController();
    live.speaking = controller;
    const signal = AbortSignal.any([controller.signal, session.signal]);
    try {
      for await (const chunk of providers.tts.synthesize(text, {
        language,
        signal,
      })) {
        if (signal.aborted) break;
        await transport.play(chunk);
      }
    } finally {
      if (live.speaking === controller) live.speaking = null;
    }
    emit({ type: "reply", text, interrupted: signal.aborted });
  };

  const interrupt = async (): Promise<void> => {
    const current = live.speaking;
    if (!current) return;
    live.speaking = null;
    current.abort();
    bargeIns += 1;
    emit({ type: "barge_in" });
    await transport.clearPlayback();
  };

  // Set by `controls.end` (a holder: closures reassign it).
  const stop: { ending: { hangup: boolean } | null } = { ending: null };
  const controls: VoiceSessionControls = {
    say: (text) => speak(text),
    end: (opts) => {
      stop.ending = { hangup: opts?.hangup ?? false };
    },
  };

  // Read through a function: `respond` may set it while a turn awaits.
  const endingOf = () => stop.ending;

  const runTurn = async (utterance: string, turn: number): Promise<void> => {
    if (endingOf()) return;
    try {
      const reply = await options.respond(utterance, session.signal, controls);
      // A newer utterance overtook this one: answer that instead (a
      // closing reply is always spoken).
      if (
        reply &&
        (turn === latestTurn || endingOf()) &&
        !session.signal.aborted
      ) {
        await speak(reply);
      }
    } catch (error) {
      emit({ type: "error", error });
    }
    const ending = endingOf();
    if (ending) {
      session.abort();
      if (ending.hangup) await transport.hangup();
    }
  };

  if (options.greeting) {
    chain = speak(options.greeting).catch((error: unknown) =>
      emit({ type: "error", error }),
    );
  }

  try {
    for await (const event of providers.stt.transcribe(transport.audio, {
      language,
      signal: session.signal,
    })) {
      if (session.signal.aborted) break;
      if (event.type === "speech_started") {
        await interrupt();
        continue;
      }
      if (event.type !== "final") continue;
      const utterance = event.text.trim();
      if (!utterance) continue;
      turns += 1;
      const turn = (latestTurn = turns);
      emit({ type: "utterance", text: utterance });
      chain = chain.then(() => runTurn(utterance, turn));
    }
  } finally {
    // The caller hung up (or the session was stopped): stop talking and
    // cancel the turn in flight, so nothing is played to a dead line.
    options.signal?.removeEventListener("abort", stopSession);
    session.abort();
    live.speaking?.abort();
    await chain;
  }
  return { turns, bargeIns };
}
