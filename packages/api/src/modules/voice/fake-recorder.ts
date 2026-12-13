/**
 * Fake call recorder (issue #529): records nothing real. It returns fixed
 * bytes and notes what the caller had heard when it was started, for tests
 * and local development.
 */
import type { FakeCallTransport } from "./fake";
import type { CallRecorder } from "./recording";

export interface FakeCallRecorder extends CallRecorder {
  readonly started: boolean;
  readonly stopped: boolean;
  /** What the caller had heard when recording started. */
  readonly playedBeforeStart: string[];
  readonly audio: Uint8Array;
}

export function createFakeCallRecorder(options: {
  transport: FakeCallTransport;
  mimeType?: string;
}): FakeCallRecorder {
  const audio = new TextEncoder().encode(`fake-recording-${Date.now()}`);
  const state = {
    started: false,
    stopped: false,
    playedBeforeStart: [] as string[],
  };
  return {
    audio,
    get started() {
      return state.started;
    },
    get stopped() {
      return state.stopped;
    },
    get playedBeforeStart() {
      return state.playedBeforeStart;
    },
    start() {
      state.started = true;
      state.playedBeforeStart = [...options.transport.played];
    },
    async stop() {
      state.stopped = true;
      if (!state.started) return null;
      return { audio, mimeType: options.mimeType ?? "audio/ogg" };
    },
  };
}
