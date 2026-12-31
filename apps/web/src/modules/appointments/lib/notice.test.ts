import { describe, expect, it } from "vitest";

import { dialogNoticeKey, noticeFeedback, willReachOnWhatsApp } from "./notice";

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

const mapped = (over = {}) => ({
  status: "approved",
  appointmentNotice: "cancel",
  variableCount: 2,
  ...over,
});

describe("willReachOnWhatsApp", () => {
  const closed = { windowOpen: false, optedOut: false };
  const all = { hasTime: true, hasService: true };

  it("reaches everyone inside the reply window", () => {
    for (const action of ["confirm", "reject", "cancel"] as const) {
      const open = { windowOpen: true, optedOut: true };
      expect(willReachOnWhatsApp(open, action, undefined, all)).toBe(true);
    }
  });

  it("never tells of a rejection after it, whatever is mapped", () => {
    expect(willReachOnWhatsApp(closed, "reject", [mapped()], all)).toBe(false);
  });

  it("needs the action's own approved template after it", () => {
    const answer = (templates: ReturnType<typeof mapped>[]) =>
      willReachOnWhatsApp(closed, "cancel", templates, all);
    expect(answer([mapped()])).toBe(true);
    expect(answer([])).toBe(false);
    expect(answer([mapped({ status: "rejected" })])).toBe(false);
    expect(answer([mapped({ appointmentNotice: "confirm" })])).toBe(false);
    const optedOut = { windowOpen: false, optedOut: true };
    expect(willReachOnWhatsApp(optedOut, "cancel", [mapped()], all)).toBe(
      false,
    );
  });

  it("sends no template with a value missing", () => {
    const none = { hasTime: false, hasService: true };
    expect(willReachOnWhatsApp(closed, "cancel", [mapped()], none)).toBe(false);
    const noService = { hasTime: true, hasService: false };
    const long = mapped({ variableCount: 3 });
    expect(willReachOnWhatsApp(closed, "cancel", [long], noService)).toBe(
      false,
    );
    // Two languages, one of them short enough: the API picks, not we.
    expect(
      willReachOnWhatsApp(closed, "cancel", [long, mapped()], noService),
    ).toBeUndefined();
  });

  it("promises nothing while the templates are unknown", () => {
    expect(
      willReachOnWhatsApp(closed, "cancel", undefined, all),
    ).toBeUndefined();
  });
});
