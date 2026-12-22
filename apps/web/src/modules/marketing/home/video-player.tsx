"use client";

import { useEffect, useRef, useState } from "react";

import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

// MP4 first: WebKit accepted the WebM but never played it (#967). The codecs
// let a browser without H.264 skip straight to the WebM.
const SOURCES = [
  { extension: "mp4", type: 'video/mp4; codecs="avc1.64001F"' },
  { extension: "webm", type: 'video/webm; codecs="vp9"' },
] as const;

export function VideoPlayer({
  playLabel,
  pauseLabel,
}: {
  playLabel: string;
  pauseLabel: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [demo, setDemo] = useState<string>();
  const [isPlaying, setIsPlaying] = useState(false);
  const Icon = isPlaying ? Icons.Pause : Icons.Play;

  // next-themes resolves both stored preferences and system changes on <html>.
  // Leave the server poster unset. A new video discards even a paused frame.
  useEffect(() => {
    const root = document.documentElement;
    let previous: boolean | undefined;
    const sync = () => {
      const dark = root.classList.contains("dark");
      if (dark === previous) return;
      previous = dark;
      if (ref.current && !ref.current.paused) ref.current.pause();
      setIsPlaying(false);
      setDemo(dark ? "/media/product-demo-dark" : "/media/product-demo");
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  const togglePlayback = () => {
    const video = ref.current;
    if (!video || !demo) return;
    if (!video.paused) {
      video.pause();
      return;
    }

    // preload is a hint. Withhold both sources until an explicit Play.
    if (!video.hasChildNodes()) {
      for (const { extension, type } of SOURCES) {
        const source = document.createElement("source");
        source.type = type;
        source.src = `${demo}.${extension}`;
        video.append(source);
      }
    }
    void video.play().catch(() => {
      if (ref.current === video) setIsPlaying(false);
    });
  };

  return (
    <>
      <button
        type="button"
        aria-controls="product-demo"
        className={buttonVariants({ size: "lg" })}
        onClick={togglePlayback}
      >
        <Icon aria-hidden />
        {isPlaying ? pauseLabel : playLabel}
      </button>
      <video
        key={demo}
        ref={ref}
        id="product-demo"
        aria-labelledby="video-title"
        aria-describedby="video-description"
        className="bg-card mt-3 aspect-video h-auto w-full max-w-[60rem] rounded-xl border shadow-lg"
        width={960}
        height={540}
        poster={demo && `${demo}.webp`}
        preload="none"
        muted
        loop
        playsInline
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
      />
    </>
  );
}
