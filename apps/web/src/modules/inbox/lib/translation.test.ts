import { describe, expect, it } from "vitest";

import {
  isTranslating,
  languageName,
  messagesToTranslate,
  TRANSLATE_BATCH,
  translatedText,
} from "./translation";

const received = {
  language: "en",
  messageLanguage: "ar",
  content: "Where is my order?",
  isOriginal: false,
};

describe("isTranslating", () => {
  it("needs a live provider, the workspace switch and a language", () => {
    const on = { available: true, enabled: true, language: "en" };
    expect(isTranslating(on)).toBe(true);
    expect(isTranslating({ ...on, available: false })).toBe(false);
    expect(isTranslating({ ...on, enabled: false })).toBe(false);
    expect(isTranslating({ ...on, language: null })).toBe(false);
    expect(isTranslating(undefined)).toBe(false);
  });
});

describe("messagesToTranslate", () => {
  it("asks once for customer messages without a translation, one batch at most", () => {
    const messages = [
      { id: "v1", senderType: "visitor" as const, translation: null },
      { id: "v2", senderType: "visitor" as const, translation: received },
      { id: "a1", senderType: "agent" as const, translation: null },
      { id: "h1", senderType: "human" as const, translation: null },
      { id: "v3", senderType: "visitor" as const, translation: null },
    ];
    expect(messagesToTranslate(messages, new Set())).toEqual(["v1", "v3"]);
    expect(messagesToTranslate(messages, new Set(["v1"]))).toEqual(["v3"]);

    const many = Array.from({ length: TRANSLATE_BATCH + 5 }, (_, i) => ({
      id: `m${i}`,
      senderType: "visitor" as const,
      translation: null,
    }));
    expect(messagesToTranslate(many, new Set())).toHaveLength(TRANSLATE_BATCH);
  });
});

describe("translatedText", () => {
  it("shows a customer message in the reader's language, the original one click away", () => {
    const message = { content: "أين طلبي؟", translation: received };
    expect(translatedText(message, false)).toEqual({
      text: "Where is my order?",
      showsOriginal: false,
      kind: "received",
      messageLanguage: "ar",
    });
    expect(translatedText(message, true)).toMatchObject({
      text: "أين طلبي؟",
      showsOriginal: true,
    });
  });

  it("shows a translated staff reply as typed, the sent translation one click away", () => {
    const message = {
      content: "طلبك في الطريق.",
      translation: {
        language: "en",
        messageLanguage: "ar",
        content: "Your order is on its way.",
        isOriginal: true,
      },
    };
    expect(translatedText(message, false)).toEqual({
      text: "Your order is on its way.",
      showsOriginal: true,
      kind: "sent",
      messageLanguage: "ar",
    });
    expect(translatedText(message, true)).toMatchObject({
      text: "طلبك في الطريق.",
      showsOriginal: false,
    });
  });

  it("has nothing to toggle when the customer already writes in the reader's language", () => {
    expect(translatedText({ content: "Hi", translation: null }, false)).toBe(
      null,
    );
    expect(
      translatedText(
        {
          content: "Hi",
          translation: { ...received, messageLanguage: "en", content: "Hi" },
        },
        false,
      ),
    ).toBe(null);
  });
});

describe("languageName", () => {
  it("names a language in the UI language, else keeps the code", () => {
    expect(languageName("ar", "en")).toBe("Arabic");
    expect(languageName("en", "ar")).toBe("الإنجليزية");
    expect(languageName("", "en")).toBe("");
  });
});
