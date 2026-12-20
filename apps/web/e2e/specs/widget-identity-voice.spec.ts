import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CORS, stubSiteAndApi, switchToB } from "../helpers/widget-stub";

/**
 * Signed website users (issue #514), web calls: words recorded for one site
 * user are never sent as the next one's after a switch without a reload.
 */

/** One loud second of tone, then two of silence: one spoken turn. */
function speechWav(): string {
  const rate = 16_000;
  const samples = rate * 3;
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < rate; i += 1) {
    data.writeInt16LE(
      Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 20_000),
      i * 2,
    );
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  const file = join(tmpdir(), "baynun-widget-speech.wav");
  writeFileSync(file, Buffer.concat([header, data]));
  return file;
}

// A fake microphone that "speaks" for the voice test (harmless for the others).
test.use({
  permissions: ["microphone"],
  launchOptions: {
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${speechWav()}`,
    ],
  },
});

test.describe("voice", () => {
  // Fake media flags are Chromium-only.
  test.skip(({ browserName }) => browserName !== "chromium");
  // A secure origin (localhost), so a web call can start.
  const VOICE_SITE = "http://localhost:4599/";
  test("a voice turn transcribing at a user switch is not sent as B", async ({
    page,
  }) => {
    let release: (() => void) | undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let transcribing = false;
    const streams = await stubSiteAndApi(page, {
      preChat: false,
      site: VOICE_SITE,
      voice: true,
      onTranscribe: async (route) => {
        transcribing = true;
        await released;
        await route.fulfill({ headers: CORS, json: { text: "A spoken" } });
      },
    });
    await page.goto(VOICE_SITE);
    await page.getByRole("button", { name: "Open chat" }).click();
    await page.getByRole("button", { name: "Voice call" }).click();
    await expect.poll(() => transcribing, { timeout: 20_000 }).toBe(true);

    await switchToB(page);
    release?.();

    await page.waitForTimeout(1500);
    expect(streams.filter((call) => call.user === "user-b")).toEqual([]);
    await expect(page.getByText("A spoken")).toHaveCount(0);
  });
});
