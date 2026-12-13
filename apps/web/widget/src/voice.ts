/**
 * Web call from the widget (issue #527): the visitor talks, the agent
 * answers aloud, in turns. Each utterance is recorded until the visitor
 * pauses, transcribed by the server, sent as a normal chat turn (so it shows
 * in the transcript) and the stored reply is played back. Plain HTTP and
 * MediaRecorder, so it runs on mobile browsers too.
 */

export type CallState = "starting" | "listening" | "thinking" | "speaking";
export type CallError = "denied" | "unavailable" | "failed";

/** Microphone failures, as the visitor can act on them. */
export function micErrorOf(error: unknown): CallError {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "NotAllowedError" || name === "SecurityError"
    ? "denied"
    : "unavailable";
}

/** Whether this browser can record and play a call (HTTPS, mic, recorder). */
export function canCall(win: Window = window): boolean {
  return (
    win.isSecureContext &&
    typeof win.navigator.mediaDevices?.getUserMedia === "function" &&
    typeof (win as Window & { MediaRecorder?: unknown }).MediaRecorder ===
      "function"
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
  const threshold = options.threshold ?? 0.03;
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
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  context = AudioCtx ? new AudioCtx() : null;

  const end = () => {
    if (ended) return;
    ended = true;
    clearInterval(timer);
    if (recorder?.state === "recording") recorder.stop();
    player.pause();
    player.removeAttribute("src");
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context?.close().catch(() => undefined);
  };

  const fail = (error: CallError) => {
    if (ended) return;
    end();
    deps.onError(error);
  };

  /** Records one utterance; resolves with it once the visitor pauses. */
  const listen = (analyser: AnalyserNode | null): Promise<Blob> =>
    new Promise((resolve, reject) => {
      if (!stream) return reject(new Error("no stream"));
      const type = recorderType((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, type ? { mimeType: type } : {});
      recorder = rec;
      const parts: Blob[] = [];
      rec.addEventListener("dataavailable", (e) => {
        if (e.data.size) parts.push(e.data);
      });
      rec.addEventListener("stop", () =>
        resolve(new Blob(parts, { type: rec.mimeType || type || "" })),
      );
      rec.addEventListener("error", () => reject(new Error("recorder")));
      rec.start();
      deps.onState("listening");
      const endpoint = createEndpointer();
      const samples = new Uint8Array(analyser?.fftSize ?? 0);
      const begun = Date.now();
      timer = setInterval(() => {
        // No analyser (old browser): a fixed 6-second turn.
        let state: "wait" | "speaking" | "done";
        if (analyser) {
          analyser.getByteTimeDomainData(samples);
          state = endpoint(levelOf(samples), Date.now());
        } else {
          state = Date.now() - begun >= 6000 ? "done" : "wait";
        }
        if (state === "done") {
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
    let analyser: AnalyserNode | null = null;
    if (context) {
      void context.resume().catch(() => undefined);
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
    }
    for (;;) {
      if (ended) return;
      const audio = await listen(analyser);
      if (ended) return;
      deps.onState("thinking");
      const text = (await deps.transcribe(audio)).trim();
      if (ended || !text) continue;
      const reply = await deps.respond(text);
      if (ended || !reply) continue;
      deps.onState("speaking");
      await play(reply);
    }
  };

  run().catch(() => fail("failed"));
  return { end };
}
