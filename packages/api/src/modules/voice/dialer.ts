/**
 * The outbound side of telephony (issue #530): places a call from one of
 * the workspace's numbers. The stack chosen in #481 plugs in here; until it
 * does, `getVoiceDialer()` is null and outbound calls are refused. When the
 * callee answers, the bridge runs `handleOutboundCall` with the call's
 * audio; when the call ends unanswered it reports `endOutboundCall`. Tests
 * use `createFakeVoiceDialer`; CI never reaches a real (paid) provider.
 */

export interface OutboundDialRequest {
  /** Our `voice_call.id`; the bridge passes it back on answer and end. */
  callId: string;
  /** The workspace's number (E.164). */
  from: string;
  /** The contact's number (E.164). */
  to: string;
  /** Longest the call may last once answered (plan minutes reserved). */
  maxDurationMs: number;
}

export interface VoiceDialer {
  /** Stored as the call's `provider`. */
  readonly name: string;
  /** Starts ringing the callee; throws if the call cannot be placed. */
  placeCall(request: OutboundDialRequest): Promise<{ providerCallId: string }>;
}

let dialer: VoiceDialer | null = null;

export function getVoiceDialer(): VoiceDialer | null {
  return dialer;
}

/** Tests (and the #481 bridge at boot) install the dialer here. */
export function setVoiceDialer(next: VoiceDialer | null): void {
  dialer = next;
}

export interface FakeVoiceDialer extends VoiceDialer {
  readonly calls: OutboundDialRequest[];
}

/** Records every call it is asked to place; never rings anyone. */
export function createFakeVoiceDialer(): FakeVoiceDialer {
  const calls: OutboundDialRequest[] = [];
  return {
    name: "fake",
    calls,
    async placeCall(request) {
      calls.push(request);
      return { providerCallId: `fake-${request.callId}` };
    },
  };
}
