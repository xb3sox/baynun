// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { fail, mount, nameOf, unmountAll } from "../lib/test-dom";
import { MessageAttachments } from "./message-attachments";

import type { MessageAttachment } from "../lib/types";

vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const photo: MessageAttachment = {
  id: "file-1",
  filename: "photo.png",
  mimeType: "image/png",
  sizeBytes: 2048,
  visionSummary: null,
  forwardedToChatwootAt: null,
  downloadUrl: "https://files.test/photo-1",
};

const show = (file: MessageAttachment) => (
  <MessageAttachments attachments={[file]} align="start" />
);

const parts = (host: HTMLElement) => ({
  image: host.querySelector("img"),
  link: host.querySelector("a"),
});

describe("files sent with a message", () => {
  afterEach(unmountAll);

  it("shows a picture as a picture that opens in full", async () => {
    const { image, link } = parts((await mount(show(photo))).host);
    expect(image?.getAttribute("alt")).toBe("photo.png");
    expect(link?.getAttribute("href")).toBe(photo.downloadUrl);
  });

  it("names any other file and lets it be saved", async () => {
    const { host } = await mount(
      show({ ...photo, filename: "bill.pdf", mimeType: "application/pdf" }),
    );
    const { image, link } = parts(host);
    expect(image).toBeNull();
    expect(host.textContent).toContain("bill.pdf");
    expect(link?.getAttribute("href")).toBe(photo.downloadUrl);
    expect(link && nameOf(link)).toContain("bill.pdf");
  });

  it("tries a fresh link once, then falls back to the file's name", async () => {
    const { host, update } = await mount(show(photo));
    const breakImage = async () => {
      const { image } = parts(host);
      if (!image) throw new Error("No picture to break");
      await fail(image);
    };
    await breakImage();
    expect(parts(host).image).toBeNull();
    expect(host.textContent).toContain("photo.png");

    await update(show({ ...photo, downloadUrl: "https://files.test/photo-2" }));
    expect(parts(host).image?.getAttribute("src")).toBe(
      "https://files.test/photo-2",
    );

    await breakImage();
    await update(show({ ...photo, downloadUrl: "https://files.test/photo-3" }));
    expect(parts(host).image).toBeNull();
    expect(host.textContent).toContain("photo.png");
  });
});
