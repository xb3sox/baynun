// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CallRecording, callRecordingsOf } from "./call-recording";

import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const attachment = (mimeType: string, downloadUrl = "https://s.test/a") => ({
  id: `att-${mimeType}`,
  filename: "call-recording.ogg",
  mimeType,
  sizeBytes: 10,
  visionSummary: null,
  forwardedToChatwootAt: null,
  downloadUrl,
});

/** Issue #529: staff replay a call next to its transcript. */
describe("CallRecording", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("keeps only playable audio", () => {
    expect(
      callRecordingsOf([
        attachment("audio/ogg"),
        attachment("image/png"),
        attachment("audio/mpeg", ""),
      ]).map((a) => a.mimeType),
    ).toEqual(["audio/ogg"]);
    expect(callRecordingsOf(undefined)).toEqual([]);
  });

  it("renders a labelled player, or nothing without a recording", async () => {
    await act(async () =>
      root.render(<CallRecording attachments={[attachment("audio/ogg")]} />),
    );
    const audio = host.querySelector("audio");
    expect(audio?.getAttribute("src")).toBe("https://s.test/a");
    expect(audio?.getAttribute("aria-label")).toBe("inbox.voiceCall.recording");
    expect(audio?.getAttribute("preload")).toBe("none");

    await act(async () => root.render(<CallRecording attachments={[]} />));
    expect(host.querySelector("audio")).toBeNull();
  });
});
