"use client";

import { useEffect } from "react";

/**
 * Lands hash links on their section and keeps them there while the page
 * settles. The browser scrolls to a fragment before the page is done: the
 * `Deferred` placeholders give way to real heights (`:target`, see
 * `Deferred`), and the web fonts (`display: swap`, not preloaded) swap in
 * late and re-wrap every section above the target. Chromium and Firefox hold
 * the target in place through such shifts with scroll anchoring; WebKit has
 * none, so a late Arabic face carried #faq away on Safari (#299).
 *
 * So every frame: if the target is not where landing puts it (its
 * `scroll-margin-top` keeps it clear of the sticky header) and the scroll
 * position has come to rest, scroll it into view again. Waiting for rest
 * lets an in-flight smooth scroll (a hash link click) arrive. Done once
 * the target has stayed landed for a few frames after the document and its
 * fonts have loaded (a face that loads later looks again), as soon as the
 * user takes over, or after a few seconds. Does nothing without a hash, so
 * the normal first load is untouched.
 *
 * A clicked hash link needs its own start: `next/link` changes the address
 * with `pushState`, which fires no `hashchange` and sets no `:target`.
 */
export function HashScroll() {
  useEffect(() => {
    let frame = 0;
    let startedAt = Number.NaN;
    let lastY = Number.NaN;
    let resting = 0;
    let landed = 0;
    let tookOver = false;
    /** The hash of a clicked link, until the address carries it. */
    let awaited: string | null = null;
    const events = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

    const settle = (now: number) => {
      if (Number.isNaN(startedAt)) startedAt = now;
      if (awaited !== null && window.location.hash !== awaited) {
        if (!tookOver && now - startedAt <= MAX_MS) {
          frame = requestAnimationFrame(settle);
        }
        return;
      }
      awaited = null;
      const id = decodeURIComponent(window.location.hash.slice(1));
      const target = id ? document.getElementById(id) : null;
      if (!target || tookOver || now - startedAt > MAX_MS) return;

      const y = window.scrollY;
      // Any move, however small, is a scroll still easing in.
      resting = y === lastY ? resting + 1 : 0;
      lastY = y;
      if (isLanded(target)) {
        landed = isLoaded() ? landed + 1 : 0;
        if (landed >= LANDED_FRAMES) return;
      } else {
        landed = 0;
        // At rest short of the target: layout moved it, or the scroll was
        // cut off. Land it again, at once (a smooth scroll could be cut off
        // again), as scroll anchoring would.
        if (resting >= RESTING_FRAMES) {
          resting = 0;
          target.scrollIntoView({ behavior: "instant" });
        }
      }
      frame = requestAnimationFrame(settle);
    };

    const land = () => {
      cancelAnimationFrame(frame);
      startedAt = Number.NaN;
      lastY = Number.NaN;
      resting = 0;
      landed = 0;
      tookOver = false;
      awaited = null;
      frame = requestAnimationFrame(settle);
    };
    const landClicked = (event: MouseEvent) => {
      const hash = clickedHash(event);
      if (!hash) return;
      land();
      awaited = hash;
    };
    // A face can start loading after the rest (WebKit requests some only
    // once their text paints): when it lands, look again, within the budget.
    const resume = () => {
      if (tookOver) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(settle);
    };
    // The user taking the wheel always wins over landing the anchor.
    const stop = () => {
      tookOver = true;
      cancelAnimationFrame(frame);
    };

    land();
    for (const type of events) {
      window.addEventListener(type, stop, { passive: true });
    }
    window.addEventListener("hashchange", land);
    window.addEventListener("click", landClicked);
    document.fonts.addEventListener("loadingdone", resume);
    return () => {
      cancelAnimationFrame(frame);
      for (const type of events) {
        window.removeEventListener(type, stop);
      }
      window.removeEventListener("hashchange", land);
      window.removeEventListener("click", landClicked);
      document.fonts.removeEventListener("loadingdone", resume);
    };
  }, []);

  return null;
}

/** The hash of a plainly clicked link to a place on this same page. */
const clickedHash = (event: MouseEvent) => {
  if (event.button || event.ctrlKey || event.metaKey) return null;
  if (event.shiftKey || event.altKey) return null;
  const link =
    event.target instanceof Element ? event.target.closest("a") : null;
  return link && link.pathname === window.location.pathname ? link.hash : null;
};

/**
 * The target's top is at its scroll margin, or the page cannot scroll any
 * further toward it (a target near either end of the page).
 */
const isLanded = (target: HTMLElement) => {
  const margin =
    Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  const offset = target.getBoundingClientRect().top - margin;
  if (Math.abs(offset) < TOLERANCE_PX) return true;
  const end = document.documentElement.scrollHeight - window.innerHeight;
  return offset > 0
    ? window.scrollY >= end - TOLERANCE_PX
    : window.scrollY < TOLERANCE_PX;
};

/** Nothing still loading can move the page: the document and its fonts. */
const isLoaded = () =>
  document.readyState === "complete" && document.fonts.status === "loaded";

/** Never fight the page for longer than this, even if it never settles. */
const MAX_MS = 5000;
/** Smaller differences are rounding (fractional scroll, high DPI), not moves. */
const TOLERANCE_PX = 1;
/** Frames the scroll position must hold before a scroll counts as over. */
const RESTING_FRAMES = 3;
/** Frames the target must stay landed, once loaded, before we are done. */
const LANDED_FRAMES = 10;
