/**
 * Web call from the widget (issue #527): the visitor talks, the agent
 * answers aloud, in turns. Each utterance is recorded until the visitor
 * pauses, transcribed by the server, sent as a normal chat turn (so it shows
 * in the transcript) and the stored reply is played back. Plain HTTP and
 * MediaRecorder, so it runs on mobile browsers too.
 */

export type CallState = "starting" | "listening" | "thinking" | "speaking";
export type CallError =
  | "denied"
  | "unavailable"
  | "failed"
  | "idle"
  | "limit"
  | "daily";

/** Microphone failures, as the visitor can act on them. */
export function micErrorOf(error: unknown): CallError {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "NotAllowedError" || name === "SecurityError"
    ? "denied"
    : "unavailable";
}

type AudioWindow = Window & {
  MediaRecorder?: unknown;
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

const audioContextOf = (win: Window) =>
  (win as AudioWindow).AudioContext ?? (win as AudioWindow).webkitAudioContext;

/** A new call id (32 hex characters); the server bills minutes per id. */
export function newCallId(random: (bytes: Uint8Array) => Uint8Array): string {
  return Array.from(random(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Name of the error a turn throws when the plan's call minutes ran out. */
export const CALL_LIMIT = "CallLimit";

/** Name of the error a turn throws when the visitor used today's minutes. */
export const CALL_DAILY_LIMIT = "CallDailyLimit";

/**
 * A failed turn's error; minutes used up (#755) ends the call as "limit",
 * the visitor's daily cap (#762) as "daily".
 */
export async function turnFailure(res: Response): Promise<Error> {
  const body = (await res.json().catch(() => null)) as {
    code?: unknown;
  } | null;
  const error = new Error(String(res.status));
  if (body?.code === "voice.minutes_exhausted") error.name = CALL_LIMIT;
  if (body?.code === "voice.visitor_minutes_exhausted") {
    error.name = CALL_DAILY_LIMIT;
  }
  return error;
}

/** How a failed turn ends the call. */
export function callErrorOf(error: unknown): CallError {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === CALL_LIMIT) return "limit";
  if (name === CALL_DAILY_LIMIT) return "daily";
  return "failed";
}

/**
 * Whether this browser can hold a call: HTTPS, a microphone, a recorder and
 * Web Audio (to hear when the visitor stops talking).
 */
export function canCall(win: Window = window): boolean {
  return (
    win.isSecureContext &&
    typeof win.navigator.mediaDevices?.getUserMedia === "function" &&
    typeof (win as AudioWindow).MediaRecorder === "function" &&
    typeof audioContextOf(win) === "function"
  );
}

/** A recording format the browser supports: Opus, else AAC (Safari). */
export function recorderType(
  isSupported: (type: string) => boolean,
): string | undefined {
  return ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg"].find((type) =>
    isSupported(type),
  );
}

/** Loudness (RMS, 0–1) of 8-bit time-domain samples centred on 128. */
export function levelOf(samples: Uint8Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (const s of samples) sum += ((s - 128) / 128) ** 2;
  return Math.sqrt(sum / samples.length);
}

export interface EndpointerOptions {
  /** Level above which the visitor counts as speaking. */
  threshold?: number;
  /** Pause after speech that ends the utterance. */
  silenceMs?: number;
  /** Longest utterance, cut off then. */
  maxMs?: number;
}

/**
 * Decides when an utterance ends from loudness samples: after the visitor
 * spoke, a pause of `silenceMs` (or `maxMs` of talking) ends it. Silence
 * before any speech never ends it.
 */
export function createEndpointer(options: EndpointerOptions = {}) {
  const threshold = options.threshold ?? 0.015;
  const silenceMs = options.silenceMs ?? 1200;
  const maxMs = options.maxMs ?? 30_000;
  let startedAt: number | null = null;
  let lastLoudAt = 0;
  return (level: number, now: number): "wait" | "speaking" | "done" => {
    if (level >= threshold) {
      startedAt ??= now;
      lastLoudAt = now;
    }
    if (startedAt === null) return "wait";
    if (now - lastLoudAt >= silenceMs || now - startedAt >= maxMs) {
      return "done";
    }
    return "speaking";
  };
}

export interface VoiceCallDeps {
  /** The visitor's words in one recording; "" when nothing was heard. */
  transcribe: (audio: Blob) => Promise<string>;
  /** Sends the words as a chat turn; the reply's audio, or null. */
  respond: (text: string) => Promise<Blob | null>;
  onState: (state: CallState) => void;
  /** The call ended by itself (it is over: no `end` needed). */
  onError: (error: CallError) => void;
}

const TICK_MS = 100;
/** Recording bitrate: speech stays clear and a turn stays small. */
const BITS_PER_SECOND = 32_000;
/** Silence before the visitor speaks: that recording is dropped, unsent. */
const PRE_SPEECH_MS = 15_000;
/** Dropped silent recordings, or unheard turns, in a row that end the call. */
const MAX_IDLE_TURNS = 4;
/** Longest call (the server's per-call cap is 30 minutes too). */
const MAX_CALL_MS = 30 * 60_000;

/**
 * Starts a call; call it from the click handler, so mobile browsers allow
 * the microphone and later playback. `end` hangs up at any point.
 */
export function startVoiceCall(deps: VoiceCallDeps): { end: () => void } {
  let ended = false;
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let recorder: MediaRecorder | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  // Created during the click: iOS then lets it play later replies.
  const player = new Audio();
  player.setAttribute("playsinline", "");
  const AudioCtx = audioContextOf(window);
  context = AudioCtx ? new AudioCtx() : null;
  const limit = setTimeout(() => fail("limit"), MAX_CALL_MS);

  const end = () => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    clearTimeout(limit);
    if (recorder?.state === "recording") recorder.stop();
    player.pause();
    player.removeAttribute("src");
    // Fires `emptied`, so a reply being played stops waiting.
    player.load();
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context?.close().catch(() => undefined);
  };

  const fail = (error: CallError) => {
    if (ended) return;
    end();
    deps.onError(error);
  };

  /**
   * Records one utterance; resolves with it once the visitor pauses, or
   * with null after `PRE_SPEECH_MS` of silence (nothing is sent then).
   */
  const listen = (analyser: AnalyserNode): Promise<Blob | null> =>
    new Promise((resolve, reject) => {
      if (!stream) return reject(new Error("no stream"));
      const type = recorderType((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, {
        audioBitsPerSecond: BITS_PER_SECOND,
        ...(type ? { mimeType: type } : {}),
      });
      recorder = rec;
      const parts: Blob[] = [];
      let heard = false;
      rec.addEventListener("dataavailable", (e) => {
        if (e.data.size) parts.push(e.data);
      });
      rec.addEventListener("stop", () =>
        resolve(
          heard ? new Blob(parts, { type: rec.mimeType || type || "" }) : null,
        ),
      );
      rec.addEventListener("error", () => reject(new Error("recorder")));
      rec.start();
      deps.onState("listening");
      const endpoint = createEndpointer();
      const samples = new Uint8Array(analyser.fftSize);
      const begun = Date.now();
      timer = setInterval(() => {
        analyser.getByteTimeDomainData(samples);
        const now = Date.now();
        const state = endpoint(levelOf(samples), now);
        if (state !== "wait") heard = true;
        if (state === "done" || (!heard && now - begun >= PRE_SPEECH_MS)) {
          clearInterval(timer);
          rec.stop();
        }
      }, TICK_MS);
    });

  /** Plays a reply to its end (or until it fails or the call ends). */
  const play = async (audio: Blob): Promise<void> => {
    const url = URL.createObjectURL(audio);
    const finished = new Promise<void>((resolve) => {
      player.addEventListener("ended", () => resolve(), { once: true });
      player.addEventListener("error", () => resolve(), { once: true });
      player.addEventListener("emptied", () => resolve(), { once: true });
    });
    player.src = url;
    try {
      await player.play();
      await finished;
    } catch {
      // Autoplay refused or bad audio: the transcript still shows the reply.
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const run = async () => {
    deps.onState("starting");
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      fail(micErrorOf(error));
      return;
    }
    if (ended) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    if (!context) {
      fail("unavailable");
      return;
    }
    // A suspended context reads silence: the idle limit then ends the call.
    await context.resume().catch(() => undefined);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    let idle = 0;
    for (;;) {
      if (ended) return;
      if (idle >= MAX_IDLE_TURNS) {
        fail("idle");
        return;
      }
      const audio = await listen(analyser);
      if (ended) return;
      if (!audio) {
        idle += 1;
        continue;
      }
      deps.onState("thinking");
      const text = (await deps.transcribe(audio)).trim();
      if (ended) return;
      if (!text) {
        idle += 1;
        continue;
      }
      idle = 0;
      const reply = await deps.respond(text);
      if (ended || !reply) continue;
      deps.onState("speaking");
      await play(reply);
    }
  };

  run().catch((error: unknown) => fail(callErrorOf(error)));
  return { end };
}
