import { describe, expect, it } from "vitest";

import { getAgentLanguageDefaults } from "../agents/defaults";
import {
  customerLanguage,
  detectCustomerLanguage,
<<<<<<< HEAD
  isThankYouMessage,
=======
>>>>>>> origin/release-candidate
  refusalPhraseFor,
} from "./customer-language";
import { DEFAULT_REFUSAL_PHRASE, isRefusalReply } from "./refusal-guard";

describe("detectCustomerLanguage (issue #1250)", () => {
  it.each([
    ["Do you ship to London?", "en"],
    ["Do you fix cars?", "en"],
    ["What is the price of بخور?", "en"],
    ["هل توصلون إلى لندن؟", "ar"],
    ["كم سعر iPhone 15 Pro Max؟", "ar"],
    ["كم سعر Galaxy Book 4؟", "ar"],
    ["عندكم Best Burger؟", "ar"],
    ["متوفر Call of Duty؟", "ar"],
    ["Do you sell زيت الزيتون البكر الممتاز?", "en"],
    ["هاتف Call of Duty؟", "ar"],
    ["What is the price of بخور?", "en"],
    ["Refund policy?", "en"],
    ["Opening hours?", "en"],
    ["Track order", "en"],
    ["wsh el dawam 3ndkm", "ar"],
    ["iPhone 15?", null],
    ["12345", null],
    ["👍", null],
    ["https://example.com/how/much", null],
  ])("%s", (text, language) => {
    expect(detectCustomerLanguage(text)).toBe(language);
  });

  it("falls back to earlier messages, then the page's language", () => {
    expect(
      customerLanguage({ messages: ["iPhone 15?", "كم السعر؟"], locale: "en" }),
    ).toBe("ar");
    expect(customerLanguage({ messages: ["iPhone 15?"], locale: "en" })).toBe(
      "en",
    );
    expect(customerLanguage({ messages: ["iPhone 15?"] })).toBeNull();
  });
});

describe("refusalPhraseFor (issue #1250)", () => {
  it("keeps the store's phrase in its own language only", async () => {
    const custom = "معذرة، اتصل بنا لو سمحت.";
    expect(await refusalPhraseFor("ar", custom)).toBe(custom);
    expect(await refusalPhraseFor(null, custom)).toBe(custom);
    expect(await refusalPhraseFor("en", custom)).toBe(DEFAULT_REFUSAL_PHRASE);
  });

  it("judges a phrase with both scripts by its main language", async () => {
    const branded = "Sorry, please contact بخور.";
    expect(await refusalPhraseFor("en", branded)).toBe(branded);
    expect(await refusalPhraseFor("ar", branded)).not.toBe(branded);
    const arabic = "عذرًا، تواصل مع Apple Support.";
    expect(await refusalPhraseFor("ar", arabic)).toBe(arabic);
    expect(await refusalPhraseFor("en", arabic)).toBe(DEFAULT_REFUSAL_PHRASE);
    const both = "عذرًا، لا نعرف ذلك. Sorry, we don't know.";
    expect(await refusalPhraseFor("ar", both)).toBe(both);
    expect(await refusalPhraseFor("en", both)).toBe(both);
  });

  it("sends a phrase that still counts as a refusal", async () => {
    const ar = (await getAgentLanguageDefaults("ar")).refusalPhrase;
    const en = (await getAgentLanguageDefaults("en")).refusalPhrase;
    expect(await refusalPhraseFor("ar", en)).toBe(ar);
    expect(isRefusalReply(ar, en)).toBe(true);
    expect(isRefusalReply(en, ar)).toBe(true);
  });
});
<<<<<<< HEAD

describe("isThankYouMessage (issue #1256)", () => {
  it.each([
    "شكرًا",
    "شكرا",
    "شكراً جزيلاً",
    "مشكور",
    "thanks!",
    "Thank you so much 🌹",
    "ok thanks",
  ])("%s", (text) => {
    expect(isThankYouMessage(text)).toBe(true);
  });

  it("leaves a possible yes to the agent's question to the agent", () => {
    const asked = "Shall I book Tuesday at 4?";
    expect(isThankYouMessage("ok thanks", asked)).toBe(false);
    expect(isThankYouMessage("تمام شكرا", "أحجز لك الثلاثاء؟")).toBe(false);
    expect(isThankYouMessage("شكرًا", asked)).toBe(true);
    expect(isThankYouMessage("ok thanks", "Delivery is free.")).toBe(true);
  });

  it.each([
    "شكرا، كم التوصيل؟",
    "شكرا كم سعر الورد",
    "thanks, do you ship to London",
    "تسلم الطلب متى",
    "تسلم؟",
    "ok",
    "",
  ])("not: %s", (text) => {
    expect(isThankYouMessage(text)).toBe(false);
  });
});
=======
>>>>>>> origin/release-candidate
