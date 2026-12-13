import { describe, expect, it } from "vitest";

import { dialogNoticeKey, noticeFeedback } from "./notice";

describe("noticeFeedback", () => {
  it("says where the customer was told", () => {
    expect(
      noticeFeedback({
        deliveredTo: "whatsapp",
        notReached: null,
        repeated: false,
        pending: false,
      }),
    ).toEqual({ key: "notice.deliveredTo.whatsapp", type: "success" });
    expect(
      noticeFeedback({
        deliveredTo: "widget",
        notReached: null,
        repeated: true,
        pending: false,
      }),
    ).toEqual({ key: "notice.alreadyTold", type: "success" });
  });

  it("says a repeated send is still in flight", () => {
    expect(
      noticeFeedback({
        deliveredTo: "email",
        notReached: null,
        repeated: true,
        pending: true,
      }),
    ).toEqual({ key: "notice.pending.email", type: "success" });
  });

  it("warns when the customer was not reached", () => {
    expect(
      noticeFeedback({
        deliveredTo: null,
        notReached: "outside_window",
        repeated: false,
        pending: false,
      }),
    ).toEqual({ key: "notice.notReached.outside_window", type: "warning" });
    expect(
      noticeFeedback({
        deliveredTo: null,
        notReached: null,
        repeated: false,
        pending: false,
      }),
    ).toEqual({ key: "notice.notReached.no_channel", type: "warning" });
  });

  it("reports a Telegram notice sent or still being pushed (issue #561)", () => {
    expect(
      noticeFeedback({
        deliveredTo: "telegram",
        notReached: null,
        repeated: false,
        pending: false,
      }),
    ).toEqual({ key: "notice.deliveredTo.telegram", type: "success" });
    expect(
      noticeFeedback({
        deliveredTo: "telegram",
        notReached: null,
        repeated: false,
        pending: true,
      }),
    ).toEqual({ key: "notice.pending.telegram", type: "success" });
  });

  it("is silent for actions without a notice", () => {
    expect(noticeFeedback(null)).toBeNull();
  });
});

describe("dialogNoticeKey", () => {
  it("maps the conversation channel", () => {
    expect(dialogNoticeKey("hosted")).toBe("dialog.notice.widget");
    expect(dialogNoticeKey("whatsapp")).toBe("dialog.notice.whatsapp");
    expect(dialogNoticeKey("telegram")).toBe("dialog.notice.telegram");
    expect(dialogNoticeKey("api")).toBe("dialog.notice.other");
    expect(dialogNoticeKey(undefined)).toBe("dialog.notice.other");
  });
});
