"use client";

import Image from "next/image";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "@workspace/ui";

import styles from "./home.module.css";

import type { Film, FilmFile } from "./films";

interface FilmCard extends Film {
  readonly shop: string;
  /** The whole example in words: the chat drawn on the picture is hidden. */
  readonly label: string;
  readonly talk: React.ReactNode;
}

interface FilmRowProps {
  readonly films: readonly FilmCard[];
  readonly pauseLabel: string;
  readonly playLabel: string;
}

const CALM = "(prefers-reduced-motion: reduce)";
/** On phones and tablets the row is a strip that is pushed sideways. */
const STRIP = "(max-width: 999px)";
/** The row turns by itself once around, then stays. */
const MAX_TURNS = 4;
/** After `load`, so the films never compete with the page. */
const START_MS = 300;
/** The card's own opening, before its film starts. */
const OPENING_MS = { strip: 60, row: 380 } as const;
/** When a film does not say how long it is. */
const TURN_MS = 9000;
/** A strip moved by a button reports scrolling for this long. */
const MOVING_MS = 900;

/**
 * Four films, one open. A film is fetched only once the page is idle, the row
 * is on screen and its card is open; never with reduced motion or data saving,
 * unless the visitor presses play.
 */
export const FilmRow = ({ films, pauseLabel, playLabel }: FilmRowProps) => {
  const rowRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [isSeen, setIsSeen] = useState(false);
  /** The card whose film runs: it follows `open` once that card has opened. */
  const [playing, setPlaying] = useState<number | null>(null);
  const turn = useRef({ timer: 0, count: 0, isTouched: false, movedAt: 0 });
  const canPlay = isReady && isSeen && !isPaused;

  const stopTurning = () => {
    turn.current.isTouched = true;
    window.clearTimeout(turn.current.timer);
  };

  const goTo = (index: number) => {
    const row = rowRef.current;
    const card = row?.children[index];
    if (row && card && matchMedia(STRIP).matches) {
      turn.current.movedAt = Date.now();
      const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
      row.scrollBy({
        left: startOf(card) - startOf(row) + (isRtl(row) ? gap : -gap),
        behavior: matchMedia(CALM).matches ? "instant" : "smooth",
      });
    }
    setOpen(index);
  };

  const turnAfter = (ms: number) => {
    const state = turn.current;
    window.clearTimeout(state.timer);
    if (state.isTouched || state.count >= MAX_TURNS) return;
    if (matchMedia(CALM).matches) return;
    state.timer = window.setTimeout(() => {
      state.count += 1;
      goTo((open + 1) % films.length);
    }, ms);
  };
  const onFilmStart = useEffectEvent(() => turnAfter(TURN_MS));
  const onStripChange = useEffectEvent((isStrip: boolean) => {
    rowRef.current?.scrollTo({ left: 0, behavior: "instant" });
    if (isStrip && open) goTo(open);
  });

  useEffect(() => {
    let timer = 0;
    const start = () => {
      timer = window.setTimeout(() => {
        const { connection } = navigator as Navigator & {
          connection?: { saveData?: boolean };
        };
        if (matchMedia(CALM).matches || connection?.saveData) setIsPaused(true);
        setIsReady(true);
      }, START_MS);
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("load", start);
    };
  }, []);

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const observer = new IntersectionObserver(
      ([entry]) => setIsSeen(!!entry?.isIntersecting),
      { threshold: 0.35 },
    );
    observer.observe(row);
    const strip = matchMedia(STRIP);
    const change = () => onStripChange(strip.matches);
    strip.addEventListener("change", change);
    return () => {
      observer.disconnect();
      strip.removeEventListener("change", change);
    };
  }, []);

  useEffect(() => {
    const state = turn.current;
    const delay = matchMedia(STRIP).matches ? OPENING_MS.strip : OPENING_MS.row;
    const timer = window.setTimeout(
      () => {
        setPlaying(canPlay ? open : null);
        if (canPlay) onFilmStart();
      },
      canPlay ? delay : 0,
    );
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(state.timer);
    };
  }, [canPlay, open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLUListElement>) => {
    // Alt and the arrow is "back" in the browser.
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return;
    const row = event.currentTarget;
    const to = cardForKey(event.key, open, films.length, isRtl(row));
    if (to === null) return;
    event.preventDefault();
    stopTurning();
    row.children[to]
      ?.querySelector<HTMLElement>("button")
      ?.focus({ preventScroll: true });
    goTo(to);
  };

  /** The finger moves the strip; the card that stops first in line is open. */
  const handleScroll = (event: React.UIEvent<HTMLUListElement>) => {
    const row = event.currentTarget;
    if (!matchMedia(STRIP).matches) return;
    if (Date.now() - turn.current.movedAt < MOVING_MS) return;
    const isAtEnd =
      Math.abs(row.scrollLeft) + row.clientWidth >= row.scrollWidth - 2;
    const distances = [...row.children].map((card) =>
      Math.abs(startOf(card) - startOf(row)),
    );
    setOpen(
      isAtEnd ? films.length - 1 : distances.indexOf(Math.min(...distances)),
    );
  };

  return (
    <ul
      ref={rowRef}
      className={styles.row}
      data-paused={isPaused || undefined}
      onKeyDown={handleKeyDown}
      onScroll={handleScroll}
      onPointerDown={stopTurning}
      onTouchStart={stopTurning}
      onWheel={stopTurning}
    >
      {films.map((film, index) => {
        const isOpen = index === open;
        return (
          <li
            key={film.id}
            className={cn(styles.card, isOpen && styles.on)}
            style={{ ...film.focus, "--i": index } as React.CSSProperties}
          >
            <div className={styles.a}>
              <div className={styles.b}>
                <div className={styles.p}>
                  <Image
                    src={film.poster}
                    alt=""
                    unoptimized
                    preload={index === 0}
                    fetchPriority={index === 0 ? "high" : "low"}
                    loading={index === 0 ? undefined : "eager"}
                  />
                  <Video
                    files={film.files}
                    isPlaying={index === playing}
                    onRound={turnAfter}
                  />
                </div>
              </div>
            </div>
            <button
              type="button"
              className={styles.hit}
              aria-expanded={isOpen}
              onClick={() => {
                stopTurning();
                goTo(index);
              }}
            >
              <span className="sr-only">{film.label}</span>
            </button>
            <p className={styles.tag} aria-hidden>
              {film.shop}
            </p>
            <div className={styles.over} aria-hidden>
              {film.talk}
            </div>
            <button
              type="button"
              className={styles.pause}
              aria-label={isPaused ? playLabel : pauseLabel}
              onClick={() => setIsPaused(!isPaused)}
            >
              <svg viewBox="0 0 14 14" fill="currentColor" aria-hidden>
                <path d={isPaused ? PLAY : PAUSE} />
              </svg>
            </button>
          </li>
        );
      })}
    </ul>
  );
};

/** The film over its poster, fetched the first time it plays. */
const Video = ({
  files,
  isPlaying,
  onRound,
}: {
  files: readonly FilmFile[];
  isPlaying: boolean;
  onRound: (ms: number) => void;
}) => {
  const ref = useRef<HTMLVideoElement>(null);
  const [isWanted, setIsWanted] = useState(false);
  const [isShown, setIsShown] = useState(false);
  if (isPlaying && !isWanted) setIsWanted(true);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (isPlaying) video.play().catch(() => undefined);
    else video.pause();
  }, [isPlaying]);

  if (!isWanted) return null;
  return (
    <video
      ref={ref}
      className={cn(isShown && styles.go)}
      muted
      loop
      playsInline
      preload="none"
      tabIndex={-1}
      aria-hidden
      onPlaying={(event) => {
        const { duration, currentTime } = event.currentTarget;
        setIsShown(true);
        if (isPlaying && Number.isFinite(duration))
          onRound((duration - currentTime) * 1000);
      }}
    >
      {files.map((file) => (
        <source key={file.type} {...file} />
      ))}
    </video>
  );
};

const isRtl = (element: Element) =>
  getComputedStyle(element).direction === "rtl";

const startOf = (element: Element) => {
  const { left, right } = element.getBoundingClientRect();
  return isRtl(element) ? right : left;
};

const cardForKey = (key: string, open: number, count: number, rtl: boolean) => {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const forward = rtl ? "ArrowLeft" : "ArrowRight";
  const back = rtl ? "ArrowRight" : "ArrowLeft";
  if (key === forward) return (open + 1) % count;
  if (key === back) return (open - 1 + count) % count;
  return null;
};

const PAUSE =
  "M3 1h1.400a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1ZM9.600 1H11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9.600a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1Z";
const PLAY =
  "M3 1.600v10.800a.6.6 0 0 0 .9.5l8.600-5.400a.6.6 0 0 0 0-1L3.900 1.100a.6.6 0 0 0-.9.5Z";
