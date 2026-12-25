// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HashScroll } from "./hash-scroll";

import type { Root } from "react-dom/client";

/**
 * A fake page: the target's place in the document (`top`), the scroll
 * position (`y`), and what is still loading. `scrollIntoView` lands the
 * target at its 80px scroll margin, at once unless a test says otherwise.
 */
interface FakePage {
  top: number;
  y: number;
  readyState: DocumentReadyState;
  fonts: FontFaceSetLoadStatus;
}

const MARGIN = 80;

describe("HashScroll", () => {
  let frames: FrameRequestCallback[] = [];
  let now = 0;
  let page: FakePage;
  let root: Root;
  let target: HTMLElement;
  let scrollIntoView: ReturnType<typeof vi.fn<() => void>>;
  let fonts: EventTarget;

  /** Runs up to `count` frames; `beforeFrame` moves the page between them. */
  const runFrames = (count: number, beforeFrame?: (index: number) => void) => {
    for (let i = 0; i < count && frames.length > 0; i++) {
      beforeFrame?.(i);
      now += 16;
      frames.shift()?.(now);
    }
  };

  const mount = () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root.render(<HashScroll />));
  };

  beforeEach(() => {
    frames = [];
    now = 0;
    page = { top: 5000, y: 0, readyState: "complete", fonts: "loaded" };
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.spyOn(window, "scrollY", "get").mockImplementation(() => page.y);
    vi.spyOn(document, "readyState", "get").mockImplementation(
      () => page.readyState,
    );
    fonts = new EventTarget();
    Object.defineProperty(fonts, "status", { get: () => page.fonts });
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: fonts,
    });
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 20_000,
    });
    window.location.hash = "#faq";

    target = document.createElement("section");
    target.id = "faq";
    target.style.scrollMarginTop = `${MARGIN}px`;
    target.getBoundingClientRect = () =>
      DOMRect.fromRect({ y: page.top - page.y });
    scrollIntoView = vi.fn<() => void>(() => {
      page.y = page.top - MARGIN;
    });
    target.scrollIntoView = scrollIntoView;
    document.body.append(target);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, "fonts");
    Reflect.deleteProperty(document.documentElement, "scrollHeight");
    document.body.innerHTML = "";
    window.location.hash = "";
  });

  it("lands the target, then stops once it stays landed", () => {
    mount();
    runFrames(100);

    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({
      behavior: "instant",
    });
    expect(page.y).toBe(page.top - MARGIN);
    expect(frames).toHaveLength(0);
  });

  it("does nothing when the browser already landed the target", () => {
    page.y = page.top - MARGIN;
    mount();
    runFrames(100);

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });

  // #299: a late web font re-wraps the page above the target; WebKit has no
  // scroll anchoring, so nothing but HashScroll brings the target back.
  it.each([
    ["its web fonts", { fonts: "loading" }],
    ["the document", { readyState: "interactive" }],
  ] as const)(
    "keeps the target landed until %s finished loading",
    (_, loading) => {
      Object.assign(page, loading);
      mount();
      // Landed and still for well over the frames it takes to finish.
      runFrames(40);
      expect(scrollIntoView).toHaveBeenCalledTimes(1);

      // The face swaps in (or the load completes) and moves the target.
      Object.assign(page, { fonts: "loaded", readyState: "complete" });
      page.top += 640;
      runFrames(100);

      expect(scrollIntoView).toHaveBeenCalledTimes(2);
      expect(page.y).toBe(page.top - MARGIN);
      expect(frames).toHaveLength(0);
    },
  );

  it("looks again when a face that started loading late lands", () => {
    mount();
    runFrames(100);
    expect(frames).toHaveLength(0);

    // WebKit requested this face only once its text painted.
    page.top += 640;
    fonts.dispatchEvent(new Event("loadingdone"));
    runFrames(100);

    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(page.y).toBe(page.top - MARGIN);
  });

  it("lands again when the scroll stops short of the target", () => {
    // The first scroll is cut off at the start (e.g. an interrupted smooth
    // scroll); the target is still far below the fold.
    scrollIntoView.mockImplementationOnce(() => undefined);
    mount();
    runFrames(100);

    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(page.y).toBe(page.top - MARGIN);
  });

  it("lets the browser's smooth scroll to the hash arrive, uncut", () => {
    const destination = page.top - MARGIN;
    mount();
    // The browser eases in: a fifth of the remaining way each frame.
    runFrames(200, () => {
      const left = destination - page.y;
      page.y = Math.abs(left) < 0.5 ? destination : page.y + left / 5;
    });

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(page.y).toBe(destination);
    expect(frames).toHaveLength(0);
  });

  // Next's `<Link>` changes the hash with `pushState`: no `hashchange`, no
  // `:target`. On WebKit the click then stopped short of the invite form.
  it("lands a clicked hash link once the address changes", () => {
    window.history.replaceState(null, "", "/ar");
    const link = document.createElement("a");
    link.href = "/ar#faq";
    link.append(document.createElement("span"));
    link.addEventListener("click", (event) => event.preventDefault());
    document.body.append(link);
    mount();
    runFrames(100);
    expect(scrollIntoView).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("pointerdown"));
    link.firstElementChild?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    runFrames(20);
    expect(scrollIntoView).not.toHaveBeenCalled();

    window.history.pushState(null, "", "/ar#faq");
    runFrames(100);
    expect(page.y).toBe(page.top - MARGIN);
    expect(frames).toHaveLength(0);
  });

  it("leaves a hash link opened in a new tab alone", () => {
    page.y = page.top - MARGIN;
    const link = document.createElement("a");
    link.href = "#faq";
    link.addEventListener("click", (event) => event.preventDefault());
    document.body.append(link);
    mount();
    runFrames(100);

    page.y = 0;
    link.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
      }),
    );
    runFrames(100);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("does not re-land on sub-pixel jitter of a landed target", () => {
    const jitter = [0, 0.4, -0.2, 0.25, -0.1, 0.1];
    const landedAt = page.top;
    mount();
    runFrames(100, (i) => {
      page.top = landedAt + (jitter[i % jitter.length] ?? 0);
    });

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("stops as soon as the user takes over", () => {
    page.fonts = "loading";
    mount();
    runFrames(20);
    window.dispatchEvent(new Event("wheel"));
    page.top += 640;
    runFrames(100);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("gives up after a few seconds on a page that never settles", () => {
    page.fonts = "loading";
    mount();
    runFrames(10_000);

    expect(frames).toHaveLength(0);
    expect(now).toBeLessThan(6000);
  });
});
