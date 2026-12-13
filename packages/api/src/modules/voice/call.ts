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
  endInboundCall,
  respondToCaller,
  startInboundCall,
  voiceGreetingOf,
  voiceLanguageOf,
} from "./service";
import { runVoiceSession } from "./session";

import type { CallTransport, VoiceProviders } from "./providers";
import type { InboundCallDecision, InboundCallRequest } from "./service";
import type { VoiceSessionEvent } from "./session";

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
  onEvent?: (event: VoiceSessionEvent) => void;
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
  try {
    const result = await runVoiceSession({
      providers,
      transport: input.transport,
      language: voiceLanguageOf(foundAgent),
      greeting: voiceGreetingOf(foundAgent),
      signal: limit.signal,
      onEvent: input.onEvent,
      respond: (() => {
        let turn = 0;
        return (utterance, signal) =>
          respondToCaller(call, foundAgent, utterance, {
            turn: ++turn,
            signal,
            waitUntil: (task) => pending.push(task),
          });
      })(),
    });
    endedAt = new Date();
    if (limit.signal.aborted) reason = "minutes_exhausted";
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
    await Promise.allSettled(pending);
    await endInboundCall(call.id, { status, reason }, endedAt);
  }
}
