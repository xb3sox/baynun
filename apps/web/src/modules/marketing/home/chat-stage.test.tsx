// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatStage } from "./chat-stage";

import type { Root } from "react-dom/client";
import type { MockInstance } from "vitest";

const TEXT = { one: "one", two: "two", ask: "Ask b" };

/** Counts how often the stage (re)started its CSS timeline. */
const countStarts = (spy: MockInstance<Element["setAttribute"]>) =>
  spy.mock.calls.filter(([name]) => name === "data-live").length;

describe("ChatStage", () => {
  let container: HTMLDivElement;
  let root: Root;
  let isReduced: boolean;
  let setAttribute: MockInstance<Element["setAttribute"]>;

  beforeEach(() => {
    vi.useFakeTimers();
    isReduced = false;
    window.matchMedia = vi.fn<(query: string) => Partial<MediaQueryList>>(
      (query) => ({
        matches: isReduced && query.includes("reduce"),
        media: query,
      }),
    ) as unknown as typeof window.matchMedia;
    window.history.replaceState(null, "", "/");
    setAttribute = vi.spyOn(Element.prototype, "setAttribute");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setAttribute.mockRestore();
    vi.useRealTimers();
  });

  const render = (loop?: number) =>
    act(() =>
      root.render(
        <ChatStage
          trigger="load"
          loop={loop}
          replayLabel="Replay"
          pauseLabel="Pause"
          playLabel="Play"
        >
          <ol>
            <li data-scene="a">{TEXT.one}</li>
            <li data-scene="b">{TEXT.two}</li>
          </ol>
          <button type="button" data-preset="b" data-shift="-2300">
            {TEXT.ask}
          </button>
        </ChatStage>,
      ),
    );

  const stage = () => container.firstElementChild as HTMLElement;
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (element) => element.textContent === name || element.ariaLabel === name,
    ) as HTMLButtonElement;

  it("never starts under reduced motion", () => {
    isReduced = true;
    render(4000);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(stage().hasAttribute("data-live")).toBe(false);
  });

  it("starts under reduced motion when ?motion=force is set (dev only)", () => {
    isReduced = true;
    window.history.replaceState(null, "", "/?motion=force");
    render(4000);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(stage().hasAttribute("data-live")).toBe(true);
    expect(stage().dataset.motion).toBe("force");
  });

  it("stops the hero loop when the product video plays", () => {
    render(4000);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    const video = document.createElement("video");
    video.id = "product-demo";
    container.append(video);
    act(() => {
      video.dispatchEvent(new Event("play"));
    });
    expect(stage().hasAttribute("data-live")).toBe(false);
    expect(button("Play")).toBeDefined();
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(countStarts(setAttribute)).toBe(1);
  });

  it("pauses the product video when a chosen preset replays", () => {
    render(4000);
    act(() => button(TEXT.ask).click());
    const video = document.createElement("video");
    video.id = "product-demo";
    Object.defineProperty(video, "paused", { value: false });
    const pause = vi.spyOn(video, "pause").mockImplementation(() => {});
    container.append(video);
    act(() => button("Replay").click());
    expect(pause).toHaveBeenCalledOnce();
  });

  it("loops the timeline until paused", () => {
    render(4000);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(countStarts(setAttribute)).toBe(1);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(countStarts(setAttribute)).toBe(2);

    act(() => {
      button("Pause").click();
    });
    // Paused shows the full poster, not a frozen half-played frame.
    expect(stage().hasAttribute("data-live")).toBe(false);
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(countStarts(setAttribute)).toBe(2);

    act(() => {
      button("Play").click();
    });
    expect(stage().hasAttribute("data-live")).toBe(true);
    expect(countStarts(setAttribute)).toBe(3);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(countStarts(setAttribute)).toBe(4);
  });

  it("plays one preset question and stops the loop", () => {
    render(4000);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    act(() => {
      button("Ask b").click();
    });

    const [first, second] = container.querySelectorAll("li");
    expect(first?.hidden).toBe(true);
    expect(second?.hidden).toBe(false);
    expect(button("Ask b").getAttribute("aria-pressed")).toBe("true");
    expect(stage().style.getPropertyValue("--shift")).toBe("-2300ms");
    expect(countStarts(setAttribute)).toBe(2);

    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(countStarts(setAttribute)).toBe(2);
  });

  it("never starts while paused before the first run", () => {
    render(4000);
    act(() => {
      button("Pause").click();
    });
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(countStarts(setAttribute)).toBe(0);
  });

  it("restores the full conversation when the pressed preset is clicked again", () => {
    render(4000);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    act(() => {
      button("Ask b").click();
    });
    act(() => {
      button("Ask b").click();
    });
    expect([...container.querySelectorAll("li")].some((li) => li.hidden)).toBe(
      false,
    );
    expect(button("Ask b").getAttribute("aria-pressed")).toBe("false");
    expect(stage().style.getPropertyValue("--shift")).toBe("");
    expect(button("Pause")).toBeDefined();
  });

  it("shows a preset's final state under reduced motion", () => {
    isReduced = true;
    render(4000);
    act(() => {
      button("Ask b").click();
    });
    expect(container.querySelector("li")?.hidden).toBe(true);
    expect(stage().hasAttribute("data-live")).toBe(false);
  });
});
