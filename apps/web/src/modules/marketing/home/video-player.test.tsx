// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { VideoPlayer } from "./video-player";

const player = <VideoPlayer playLabel="Play" pauseLabel="Pause" />;

it("reserves space without guessing a theme during server rendering", () => {
  const html = renderToString(player);
  expect(html).toContain('width="960" height="540"');
  expect(html).not.toContain("/media/");
});

it("drops the playing clip on a theme change and waits for Play again", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const classes = document.documentElement.classList;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  classes.add("dark");
  try {
    await act(async () => root.render(player));
    const video = container.querySelector("video")!;
    const button = container.querySelector("button")!;
    expect(video.poster).toMatch(/product-demo-dark\.webp$/);
    expect(video.hasAttribute("src")).toBe(false);
    // No H.264 here: the player skips to the WebM.
    vi.spyOn(video, "canPlayType").mockImplementation((type) =>
      type.startsWith("video/webm") ? "probably" : "",
    );
    vi.spyOn(video, "play").mockImplementation(async () => {
      video.dispatchEvent(new Event("play"));
    });
    await act(async () => button.click());
    vi.spyOn(video, "paused", "get").mockReturnValue(false);
    const pause = vi.spyOn(video, "pause").mockImplementation(() => {});
    expect(button.textContent).toContain("Pause");
    expect(video.getAttribute("src")).toBe("/media/product-demo-dark.webm");
    await act(async () => {
      classes.replace("dark", "light");
    });
    expect(pause).toHaveBeenCalledOnce();
    const light = container.querySelector("video")!;
    expect(light.poster).toMatch(/product-demo\.webp$/);
    expect(light.hasAttribute("src")).toBe(false);
    expect(button.textContent).toContain("Play");
  } finally {
    classes.remove("dark", "light");
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
