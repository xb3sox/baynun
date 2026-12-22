"use client";

import { useRef, useState } from "react";

import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

export function VideoPlayer({
  playLabel,
  pauseLabel,
}: {
  playLabel: string;
  pauseLabel: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const Icon = isPlaying ? Icons.Pause : Icons.Play;

  const togglePlayback = () => {
    const video = ref.current;
    if (!video) return;
    if (!video.paused) {
      video.pause();
      return;
    }

    // preload is a hint. Withhold both sources until an explicit Play.
    if (!video.hasChildNodes()) {
      for (const format of ["webm", "mp4"]) {
        const source = document.createElement("source");
        source.type = `video/${format}`;
        source.src = `/media/product-demo.${format}`;
        video.append(source);
      }
    }
    void video.play().catch(() => setIsPlaying(false));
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
        ref={ref}
        id="product-demo"
        aria-labelledby="video-title"
        aria-describedby="video-description"
        className="bg-card mt-3 aspect-video h-auto w-full max-w-[60rem] rounded-xl border shadow-lg"
        width={960}
        height={540}
        poster="/media/product-demo.webp"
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
