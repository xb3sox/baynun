import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseTelegramUpdate } from "./parse";

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(
      new URL(`../../../test/fixtures/telegram/${name}.json`, import.meta.url),
      { encoding: "utf8" },
    ),
  ) as Record<string, unknown>;
}

describe("parseTelegramUpdate (recorded updates)", () => {
  it("reads a private text message", () => {
    expect(parseTelegramUpdate(fixture("update-text"))).toEqual({
      updateId: 918273001,
      chatId: "512345678",
      userId: "512345678",
      name: "Sara Khalid",
      username: "sara_k",
      type: "text",
      content: "متى تفتحون؟",
      aiText: "متى تفتحون؟",
      callbackQueryId: null,
      sentAt: new Date(1765270740 * 1000),
      details: { messageId: "101" },
    });
  });

  it("keeps the largest photo size and its caption", () => {
    const update = parseTelegramUpdate(fixture("update-photo"));
    expect(update).toMatchObject({
      type: "image",
      content: "هل هذا المنتج متوفر؟",
      aiText: "هل هذا المنتج متوفر؟",
      details: {
        fileId: "AgACAgQAAxkBAAM9Z1cccccccccccccccccccccccccccccccc",
        mimeType: "image/jpeg",
        width: 1280,
        height: 960,
      },
    });
  });

  it("stores an uncaptioned photo as a placeholder the AI does not answer", () => {
    const raw = fixture("update-photo");
    delete (raw.message as Record<string, unknown>).caption;
    expect(parseTelegramUpdate(raw)).toMatchObject({
      type: "image",
      content: "[image]",
      aiText: null,
    });
  });

  it("reads a button press as the label of the pressed button", () => {
    expect(parseTelegramUpdate(fixture("update-callback"))).toMatchObject({
      type: "button",
      chatId: "512345678",
      content: "نعم، احجز لي",
      aiText: "نعم، احجز لي",
      callbackQueryId: "2200417382915830123",
      details: { callbackData: "b:0", buttonMessageId: "58" },
    });
  });

  it("treats /start as the chat opening, not a question", () => {
    expect(parseTelegramUpdate(fixture("update-start"))).toMatchObject({
      type: "start",
      content: "/start",
      aiText: null,
    });
  });

  it("ignores groups, edits, bots and malformed updates", () => {
    expect(parseTelegramUpdate(fixture("update-group"))).toBeNull();
    expect(parseTelegramUpdate(fixture("update-edited"))).toBeNull();
    const fromBot = fixture("update-text");
    (
      (fromBot.message as Record<string, unknown>).from as Record<
        string,
        unknown
      >
    ).is_bot = true;
    expect(parseTelegramUpdate(fromBot)).toBeNull();
    expect(parseTelegramUpdate(null)).toBeNull();
    expect(parseTelegramUpdate({ update_id: "1" })).toBeNull();
    expect(parseTelegramUpdate({ update_id: 1 })).toBeNull();
  });

  it("strips bidi overrides and control characters from text", () => {
    const raw = fixture("update-text");
    (raw.message as Record<string, unknown>).text = "hi‮there\u0007";
    expect(parseTelegramUpdate(raw)).toMatchObject({
      content: "hithere",
      aiText: "hithere",
    });
  });

  it("stores other media as typed placeholders", () => {
    const raw = fixture("update-text");
    const msg = raw.message as Record<string, unknown>;
    delete msg.text;
    msg.voice = { file_id: "voice-1", duration: 3 };
    expect(parseTelegramUpdate(raw)).toMatchObject({
      type: "voice",
      content: "[voice]",
      aiText: null,
    });
  });
});
