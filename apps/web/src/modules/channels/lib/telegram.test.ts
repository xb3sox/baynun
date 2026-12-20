import { describe, expect, it } from "vitest";

import { channelsErrorKey } from "./state";
import {
  buildTelegramExtras,
  parseTelegramButtons,
  telegramBotLink,
  telegramImagePath,
  telegramPartsOf,
  validateTelegramBotDraft,
  validateTelegramExtras,
} from "./telegram";

const TOKEN = "7123456789:TEST_ONLY-not-a-real-bot-token-0000000";

describe("telegram channel helpers", () => {
  it("checks the bot token shape before calling the API", () => {
    expect(validateTelegramBotDraft({ agentId: "", botToken: "" })).toEqual({
      agentId: "required",
      botToken: "required",
    });
    expect(
      validateTelegramBotDraft({ agentId: "a1", botToken: "not-a-token" }),
    ).toEqual({ botToken: "invalid" });
    expect(
      validateTelegramBotDraft({ agentId: "a1", botToken: `  ${TOKEN}  ` }),
    ).toEqual({});
  });

  it("validates reply extras like the API does", () => {
    expect(validateTelegramExtras({ imageUrl: "", buttons: "" }, "hi")).toEqual(
      {},
    );
    expect(
      validateTelegramExtras(
        { imageUrl: "http://cdn.example.com/a.png", buttons: "" },
        "hi",
      ),
    ).toEqual({ imageUrl: "invalid" });
    expect(
      validateTelegramExtras({ imageUrl: "not a url", buttons: "" }, "hi"),
    ).toEqual({ imageUrl: "invalid" });
    expect(
      validateTelegramExtras(
        { imageUrl: "", buttons: "1\n2\n3\n4\n5\n6\n7\n8\n9" },
        "hi",
      ),
    ).toEqual({ buttons: "tooMany" });
    expect(
      validateTelegramExtras({ imageUrl: "", buttons: "x".repeat(41) }, "hi"),
    ).toEqual({ buttons: "tooLong" });
    expect(
      validateTelegramExtras(
        { imageUrl: "https://cdn.example.com/a.png", buttons: "" },
        "x".repeat(1025),
      ),
    ).toEqual({ caption: "tooLong" });
  });

  it("sends only the extras that were filled in", () => {
    expect(parseTelegramButtons(" Yes \n\n No \r\n")).toEqual(["Yes", "No"]);
    expect(buildTelegramExtras({ imageUrl: " ", buttons: "\n" })).toEqual({});
    expect(
      buildTelegramExtras({
        imageUrl: " https://cdn.example.com/a.png ",
        buttons: "نعم\nلا",
      }),
    ).toEqual({
      imageUrl: "https://cdn.example.com/a.png",
      buttons: ["نعم", "لا"],
    });
  });

  it("reads the Telegram parts of a stored message", () => {
    expect(telegramPartsOf(null)).toEqual({
      hasInboundImage: false,
      isButtonPress: false,
      imageUrl: null,
      buttons: [],
    });
    expect(
      telegramPartsOf({
        channel: "telegram",
        type: "image",
        telegram: { fileId: "AgAC", chatId: "1" },
      }).hasInboundImage,
    ).toBe(true);
    // An image type without a Telegram file is not loadable.
    expect(telegramPartsOf({ type: "image" }).hasInboundImage).toBe(false);
    expect(telegramPartsOf({ type: "button" }).isButtonPress).toBe(true);
    expect(
      telegramPartsOf({
        telegram: {
          imageUrl: "https://cdn.example.com/a.png",
          buttons: ["Yes", 3, "No"],
          sentAt: "2026-01-01T00:00:00Z",
        },
      }),
    ).toEqual({
      hasInboundImage: false,
      isButtonPress: false,
      imageUrl: "https://cdn.example.com/a.png",
      buttons: ["Yes", "No"],
    });
  });

  it("builds the image and bot links", () => {
    expect(telegramImagePath("org 1", "msg/2")).toBe(
      "/api/organizations/org%201/channels/telegram/messages/msg%2F2/image",
    );
    expect(telegramBotLink("baynun_help_bot")).toBe(
      "https://t.me/baynun_help_bot",
    );
    expect(telegramBotLink(null)).toBeNull();
  });

  it("maps Telegram API failures to their own messages", () => {
    expect(
      channelsErrorKey({ status: 422, code: "telegram.invalid_token" }),
    ).toBe("telegramInvalidToken");
    expect(channelsErrorKey({ status: 409, code: "telegram.bot_taken" })).toBe(
      "telegramBotTaken",
    );
    expect(
      channelsErrorKey({ status: 502, code: "telegram.webhook_failed" }),
    ).toBe("telegramWebhookFailed");
    expect(
      channelsErrorKey({ status: 502, code: "telegram.unreachable" }),
    ).toBe("telegramUnreachable");
    expect(
      channelsErrorKey({ status: 503, code: "telegram.not_configured" }),
    ).toBe("telegramNotConfigured");
  });
});
