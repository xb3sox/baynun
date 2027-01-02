/**
 * Runs one inbound phone call end to end (issue #526): decide (answer or
 * refuse), greet, converse through `runVoiceSession` with the agent's
 * grounded replies, then store status, duration and minutes. The telephony
 * bridge chosen in #481 calls this with the call's audio transport.
 */
import { logger } from "@workspace/shared/logger";

import { safeErrorInfo } from "../whatsapp/service";
import { getVoiceProviders } from "./providers";
import {
  canConfirmPlayback,
  isCallRecordingOn,
  playRecordingNotice,
  stopRecorder,
  storeCallRecording,
} from "./recording";
import {
  endInboundCall,
  respondToCaller,
  startInboundCall,
  voiceGreetingOf,
  voiceLanguageOf,
} from "./service";
import { runVoiceSession } from "./session";
import {
  buildTransferSummary,
  defaultTransferTargets,
  getCallHandoffState,
  loadCallUtterances,
  logCallTransfer,
  storeVoicemail,
  transferPromptsOf,
  transferToStaff,
} from "./transfer";

import type {
  CallTransport,
  TransferTarget,
  VoiceProviders,
} from "./providers";
import type { CallRecorder, CallRecording } from "./recording";
import type {
  InboundCallDecision,
  InboundCallRequest,
  VoiceCallRow,
} from "./service";
import type { VoiceSessionControls, VoiceSessionEvent } from "./session";
import type { CallHandoffState } from "./transfer";

export type InboundCallOutcome =
  | { answered: false; reason: string }
  | {
      answered: true;
      callId: string;
      status: "completed" | "failed";
      turns: number;
      bargeIns: number;
    };

export async function handleInboundCall(input: {
  request: InboundCallRequest;
  transport: CallTransport;
  /** Defaults to the deployment's configured providers. */
  providers?: VoiceProviders;
  /** Records the call when its number has recording on (#529). */
  recorder?: CallRecorder;
  onEvent?: (event: VoiceSessionEvent) => void;
  /**
   * Staff to ring, in order, when the call needs a person (issue #528).
   * Defaults to the teammate the handoff assigned, in their browser.
   */
  transferTargets?: (
    state: CallHandoffState,
    call: VoiceCallRow,
  ) => TransferTarget[] | Promise<TransferTarget[]>;
}): Promise<InboundCallOutcome> {
  const providers = input.providers ?? getVoiceProviders();
  if (!providers) {
    await input.transport.hangup();
    return { answered: false, reason: "not_configured" };
  }

  const decision: InboundCallDecision = await startInboundCall(input.request);
  if (decision.kind === "reject") {
    await input.transport.hangup();
    return { answered: false, reason: decision.reason };
  }

  const { call, foundAgent } = decision;
  // The plan's minutes left cap the call: it ends when they run out.
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), decision.maxDurationMs);
  const pending: Array<Promise<unknown>> = [];
  let status: "completed" | "failed" = "completed";
  let reason: string | undefined;
  // When the line went down: billing stops here, not after cleanup.
  let endedAt: Date | undefined;
  const language = voiceLanguageOf(foundAgent);
  let recorder: CallRecorder | null = null;
  const prompts = transferPromptsOf(language);
  // "ai" → (needs a person) → "transferred" or "voicemail" → "done".
  const handoff: { phase: "ai" | "transferred" | "voicemail" | "done" } = {
    phase: "ai",
  };
  let turn = 0;
  // Caller utterances heard so far, and how many came before the voicemail
  // prompt ended (said on hold: kept in the thread, not the voicemail).
  let heard = 0;
  let voicemailAfterTurn = Number.POSITIVE_INFINITY;

  // The conversation left AI handling (caller asked, or a handoff rule):
  // ring staff; if no one answers, take a voicemail for a callback.
  const handToPerson = async (
    state: CallHandoffState,
    reply: string | null,
    signal: AbortSignal,
    controls: VoiceSessionControls,
  ): Promise<string | null> => {
    if (reply) await controls.say(reply);
    // The closed message was the whole answer: what they say next is the
    // message staff call back about.
    if (state.isAfterHours) {
      handoff.phase = "voicemail";
      voicemailAfterTurn = heard;
      return null;
    }
    await controls.say(prompts.connecting);
    const targets = await (input.transferTargets ?? defaultTransferTargets)(
      state,
      call,
    );
    const summary = buildTransferSummary({
      fromNumber: call.fromNumber,
      utterances: await loadCallUtterances(call),
    });
    const outcome = await transferToStaff(
      input.transport,
      targets,
      summary,
      signal,
    );
    // The phase moves first: a failed inbox log must not keep the AI
    // listening on a line staff now own.
    if (outcome.connected) {
      handoff.phase = "transferred";
      controls.end();
    } else {
      handoff.phase = "voicemail";
    }
    try {
      await logCallTransfer(call, outcome, summary);
    } catch (error) {
      logger.error(
        { ...safeErrorInfo(error), callId: call.id },
        "Voice transfer log failed",
      );
    }
    if (outcome.connected || signal.aborted) return null;
    // Spoken here, not as the turn's reply: speech while on hold queued
    // newer turns, which would otherwise drop the prompt.
    await controls.say(prompts.voicemail);
    voicemailAfterTurn = heard;
    return null;
  };

  try {
    const transport = input.transport;
    if (
      input.recorder &&
      canConfirmPlayback(transport) &&
      (await isCallRecordingOn(call))
    ) {
      // The caller hears the notice in full before anything is recorded.
      await playRecordingNotice({
        providers,
        transport,
        language,
        signal: limit.signal,
      });
      if (!limit.signal.aborted) {
        await input.recorder.start();
        recorder = input.recorder;
      }
    }
    if (limit.signal.aborted) {
      // Minutes ran out during the notice: hang up, never start the session.
      endedAt = new Date();
      reason = "minutes_exhausted";
      await transport.hangup();
      return {
        answered: true,
        callId: call.id,
        status,
        turns: 0,
        bargeIns: 0,
      };
    }
    const result = await runVoiceSession({
      providers,
      transport: input.transport,
      language,
      greeting: voiceGreetingOf(foundAgent),
      signal: limit.signal,
      onEvent: (event) => {
        if (event.type === "utterance") heard += 1;
        input.onEvent?.(event);
      },
      respond: async (utterance, signal, controls) => {
        turn += 1;
        if (handoff.phase === "voicemail" && turn > voicemailAfterTurn) {
          await storeVoicemail(call, utterance, turn);
          handoff.phase = "done";
          controls.end({ hangup: true });
          return prompts.thanks;
        }
        const reply = await respondToCaller(call, foundAgent, utterance, {
          turn,
          signal,
          waitUntil: (task) => pending.push(task),
        });
        if (handoff.phase !== "ai") return reply;
        const state = await getCallHandoffState(call);
        if (!state?.needsHuman) return reply;
        return handToPerson(state, reply, signal, controls);
      },
    });
    endedAt = new Date();
    if (limit.signal.aborted) reason = "minutes_exhausted";
    else if (handoff.phase === "transferred") reason = "transferred";
    else if (handoff.phase === "done") reason = "voicemail";
    return {
      answered: true,
      callId: call.id,
      status,
      turns: result.turns,
      bargeIns: result.bargeIns,
    };
  } catch (error) {
    endedAt = new Date();
    status = "failed";
    reason = "error";
    logger.error(
      { ...safeErrorInfo(error), callId: call.id },
      "Voice call failed",
    );
    await input.transport.hangup();
    return {
      answered: true,
      callId: call.id,
      status,
      turns: 0,
      bargeIns: 0,
    };
  } finally {
    clearTimeout(timer);
    const recording = recorder
      ? await stopRecorder(recorder).catch((error: unknown) => {
          logger.error(
            { ...safeErrorInfo(error), callId: call.id },
            "Call recording could not be stopped",
          );
          return null;
        })
      : null;
    await Promise.allSettled(pending);
    await endInboundCall(call.id, { status, reason }, endedAt);
    if (recording) await keepRecording(call, recording);
  }
}

/** Best effort: a failed upload never fails the call (it is logged). */
async function keepRecording(
  call: VoiceCallRow,
  recording: CallRecording,
): Promise<void> {
  try {
    await storeCallRecording(call, recording);
  } catch (error) {
    logger.error(
      { ...safeErrorInfo(error), callId: call.id },
      "Call recording could not be stored",
    );
  }
}
