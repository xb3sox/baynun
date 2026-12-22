"use client";

import { useEffect, useRef, useState } from "react";

import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import type { ReactNode } from "react";

type Trigger = "load" | "view";

const REDUCED = "(prefers-reduced-motion: reduce)";

/**
 * Stage for a server-rendered chat scene. The scene is in its final state in
 * the HTML (the "poster"); this island only adds `data-live`, which starts the
 * CSS timeline in globals.css. `load` starts after the page has loaded and
 * the main thread is idle (the hero), `view` once the stage scrolls into view.
 * Under reduced motion it never starts.
 *
 * `loop` (ms) restarts the timeline on that period, with a pause control
 * (WCAG 2.2.2). Buttons in the scene marked `data-preset="<key>"` play one
 * question (#278): only `[data-scene~="<key>"]` items stay, the timeline
 * shifts by the button's `data-shift` (ms) and the loop stops.
 */
export function ChatStage({
  trigger,
  loop,
  replayLabel,
  pauseLabel,
  playLabel,
  replayClassName,
  className,
  children,
}: {
  trigger: Trigger;
  loop?: number;
  replayLabel?: string;
  pauseLabel?: string;
  playLabel?: string;
  replayClassName?: string;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [isStarted, setIsStarted] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [preset, setPreset] = useState<string>();
  // Read by the deferred start: a pause pressed before it keeps the poster.
  const isPausedRef = useRef(false);
  const isLooping = Boolean(loop) && !preset && !isPaused;

  useEffect(() => {
    const element = ref.current;
    if (!element || !canMove()) return;
    if (isForced()) element.dataset.motion = "force";
    // Re-checked at start: the preference can change while load/idle/view is pending.
    const start = () => {
      if (!canMove() || isPausedRef.current) return;
      element.setAttribute("data-live", "");
      setIsStarted(true);
    };

    if (trigger === "view") {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            start();
            observer.disconnect();
          }
        },
        { threshold: 0.35 },
      );
      observer.observe(element);
      return () => observer.disconnect();
    }

    // requestIdleCallback is missing in older Safari; a short timeout stands in.
    const hasIdle = typeof window.requestIdleCallback === "function";
    let idle: number | undefined;
    const schedule = () => {
      idle = hasIdle
        ? window.requestIdleCallback(start, { timeout: 1500 })
        : window.setTimeout(start, 300);
    };
    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });
    return () => {
      window.removeEventListener("load", schedule);
      if (idle === undefined) return;
      if (hasIdle) window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, [trigger]);

  useEffect(() => {
    if (!isStarted || !isLooping) return;
    const timer = window.setInterval(() => replay(ref.current), loop);
    return () => window.clearInterval(timer);
  }, [isStarted, isLooping, loop]);

  // Media play events don't bubble. Stop even a pending idle start.
  useEffect(() => {
    if (!loop) return;
    const pauseForVideo = (event: Event) => {
      if (
        !(event.target instanceof HTMLVideoElement) ||
        event.target.id !== "product-demo"
      )
        return;
      isPausedRef.current = true;
      setIsPaused(true);
      ref.current?.removeAttribute("data-live");
    };
    document.addEventListener("play", pauseForVideo, true);
    return () => document.removeEventListener("play", pauseForVideo, true);
  }, [loop]);

  // Preset buttons are server-rendered in the scene; one listener serves all.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const handleClick = (event: MouseEvent) => {
      const button =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-preset]")
          : null;
      const key = button?.dataset.preset;
      if (!button || !key) return;
      // Pressing the active preset again brings the full conversation back.
      const isClearing = button.getAttribute("aria-pressed") === "true";
      for (const item of element.querySelectorAll<HTMLElement>(
        "[data-scene]",
      )) {
        item.hidden =
          !isClearing && !(item.dataset.scene ?? "").split(" ").includes(key);
      }
      for (const other of element.querySelectorAll("[data-preset]")) {
        other.setAttribute(
          "aria-pressed",
          String(!isClearing && other === button),
        );
      }
      if (isClearing) element.style.removeProperty("--shift");
      else
        element.style.setProperty("--shift", `${button.dataset.shift ?? 0}ms`);
      pauseProductVideo();
      isPausedRef.current = false;
      setPreset(isClearing ? undefined : key);
      setIsPaused(false);
      replay(element);
      if (element.hasAttribute("data-live")) setIsStarted(true);
    };
    element.addEventListener("click", handleClick);
    return () => element.removeEventListener("click", handleClick);
  }, []);

  // Pause shows the full poster (never a half-played frame); play restarts.
  const togglePause = () => {
    const element = ref.current;
    if (!element) return;
    isPausedRef.current = !isPaused;
    setIsPaused(!isPaused);
    if (isPaused) {
      pauseProductVideo();
      replay(element);
      if (element.hasAttribute("data-live")) setIsStarted(true);
    } else element.removeAttribute("data-live");
  };

  const handleReplay = () => {
    pauseProductVideo();
    replay(ref.current);
  };

  const hasPause = Boolean(loop && !preset && pauseLabel && playLabel);
  const label = hasPause ? (isPaused ? playLabel : pauseLabel) : replayLabel;
  const ControlIcon = !hasPause
    ? Icons.RotateCcw
    : isPaused
      ? Icons.Play
      : Icons.Pause;

  return (
    <div ref={ref} className={cn("group/stage relative", className)}>
      {children}
      {label ? (
        <button
          type="button"
          onClick={hasPause ? togglePause : handleReplay}
          className={cn(
            "text-muted-foreground hover:text-foreground hover:bg-background/70 focus-visible:outline-ring absolute z-10 inline-flex size-9 items-center justify-center rounded-full transition-colors duration-(--duration-micro) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid pointer-coarse:size-11",
            "motion-reduce:hidden group-data-[motion=force]/stage:motion-reduce:inline-flex",
            replayClassName,
          )}
          aria-label={label}
          title={label}
        >
          <ControlIcon aria-hidden className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

const pauseProductVideo = () => {
  const video = document.getElementById("product-demo");
  if (video instanceof HTMLVideoElement && !video.paused) video.pause();
};

/**
 * Dev-only review flag (#278): `?motion=force` plays the timeline even under
 * reduced motion, so the owner (reduced motion on) can review it. Never in
 * production builds.
 */
const isForced = () =>
  process.env.NODE_ENV !== "production" &&
  new URLSearchParams(window.location.search).get("motion") === "force";

const canMove = () => isForced() || !window.matchMedia(REDUCED).matches;

/** Restarts the CSS timeline from its first frame. */
const replay = (element: HTMLElement | null) => {
  if (!element || !canMove()) return;
  element.removeAttribute("data-live");
  // Force a style flush so the animations restart from their first frame.
  void element.offsetWidth;
  element.setAttribute("data-live", "");
};
