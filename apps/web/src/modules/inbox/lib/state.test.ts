import { describe, expect, it } from "vitest";

import {
  TELEGRAM_THREAD,
  actionsFor,
  composerModeFor,
  contactLabel,
  deliveryErrorCode,
  deliveryProviderOf,
  deliveryThreadOf,
  EMAIL_THREAD,
  emailFailureReasonKey,
  errorKeyFor,
  failureReasonKey,
  handlingStateOf,
  handoverReasonKey,
  isUnseenByVisitor,
  metaFailureReasonKey,
  renderTemplatePreview,
  replyAccessFor,
  retryActionFor,
  statusSentence,
  systemEventKey,
  telegramFailureReasonKey,
  threadActionLayout,
  viewCountLabel,
} from "./state";

describe("inbox state rules", () => {
  it("enables only the transitions the handoff table allows", () => {
    expect(actionsFor("active")).toEqual({
      takeover: true,
      resumeAi: false,
      resolve: true,
      reopen: false,
    });
    expect(actionsFor("waiting")).toEqual({
      takeover: true,
      resumeAi: true,
      resolve: true,
      reopen: false,
    });
    expect(actionsFor("human_handling")).toEqual({
      takeover: false,
      resumeAi: true,
      resolve: true,
      reopen: false,
    });
    // An external provider owns escalated threads: nothing local applies.
    expect(actionsFor("escalated")).toEqual({
      takeover: false,
      resumeAi: false,
      resolve: false,
      reopen: false,
    });
    expect(actionsFor("closed")).toEqual({
      takeover: false,
      resumeAi: false,
      resolve: false,
      reopen: true,
    });
  });

  it("allows replies only while a human handles, or takes over a waiting one", () => {
    expect(replyAccessFor("human_handling")).toBe("allowed");
    expect(replyAccessFor("waiting")).toBe("takeover");
    expect(replyAccessFor("active")).toBe("blocked_ai");
    expect(replyAccessFor("closed")).toBe("blocked_closed");
    expect(replyAccessFor("escalated")).toBe("blocked_external");
  });

  it("keeps child tickets to internal notes (issue #518)", () => {
    for (const status of [
      "human_handling",
      "waiting",
      "active",
      "closed",
      "escalated",
    ] as const) {
      expect(replyAccessFor(status, { childTicket: true })).toBe(
        "blocked_child",
      );
    }
  });

  it("maps merge, child ticket and status refusals (issue #518)", () => {
    expect(
      errorKeyFor({ status: 422, code: "inbox.merge_contact_mismatch" }),
    ).toBe("errorMergeContact");
    expect(errorKeyFor({ status: 409, code: "inbox.already_merged" })).toBe(
      "errorAlreadyMerged",
    );
    expect(errorKeyFor({ status: 422, code: "inbox.merge_child_ticket" })).toBe(
      "errorMergeChild",
    );
    expect(errorKeyFor({ status: 409, code: "inbox.merge_escalated" })).toBe(
      "errorMergeEscalated",
    );
    expect(errorKeyFor({ status: 422, code: "inbox.child_of_child" })).toBe(
      "errorChildOfChild",
    );
    expect(
      errorKeyFor({ status: 409, code: "conversation.child_ticket" }),
    ).toBe("errorChildTicketReply");
    expect(
      errorKeyFor({ status: 409, code: "custom_status.name_conflict" }),
    ).toBe("errorStatusConflict");
    expect(errorKeyFor({ status: 422, code: "custom_status.limit" })).toBe(
      "errorStatusLimit",
    );
  });

  it("never asks to try an email again that may have been sent (#1093)", () => {
    expect(
      errorKeyFor({ status: 502, code: "email.delivery_unconfirmed" }),
    ).toBe("errorEmailUnconfirmed");
    expect(errorKeyFor({ status: 502, code: "email.send_failed" })).toBe(
      "errorGeneric",
    );
  });

  it("sends staff to Chatwoot for Chatwoot conversations", () => {
    // Chatwoot hands them to a person; a reply here has no way out.
    expect(actionsFor("active", "chatwoot")).toEqual({
      takeover: false,
      resumeAi: false,
      resolve: true,
      reopen: false,
    });
    expect(actionsFor("active", "whatsapp").takeover).toBe(true);
    for (const status of [
      "active",
      "waiting",
      "human_handling",
      "escalated",
      "closed",
    ] as const) {
      expect(replyAccessFor(status, { channel: "chatwoot" })).toBe(
        "blocked_chatwoot",
      );
    }
    expect(replyAccessFor("active", { channel: "widget" })).toBe("blocked_ai");
    expect(
      errorKeyFor({ status: 409, code: "conversation.chatwoot_managed" }),
    ).toBe("errorChatwoot");
  });

  it("maps status to the handling state shown on rows", () => {
    expect(handlingStateOf("active")).toBe("ai");
    expect(handlingStateOf("waiting")).toBe("waiting");
    expect(handlingStateOf("human_handling")).toBe("human");
    expect(handlingStateOf("escalated")).toBe("external");
  });

  it("falls back through contact name, email, phone, title", () => {
    const base = { contact: null, title: null };
    expect(contactLabel(base, "Guest")).toBe("Guest");
    expect(contactLabel({ ...base, title: "Order" }, "Guest")).toBe("Order");
    expect(
      contactLabel(
        { title: "x", contact: { name: " ", email: null, phone: "+966" } },
        "Guest",
      ),
    ).toBe("+966");
  });

  it("maps API failures to translation keys", () => {
    expect(errorKeyFor({ status: 403 })).toBe("errorForbidden");
    expect(
      errorKeyFor({ status: 409, code: "conversation.invalid_transition" }),
    ).toBe("errorConflict");
    expect(
      errorKeyFor({ status: 409, code: "conversation.not_human_handled" }),
    ).toBe("errorNotHumanHandled");
    expect(errorKeyFor({ status: 422, code: "inbox.invalid_assignee" })).toBe(
      "errorInvalidAssignee",
    );
    expect(errorKeyFor({ status: 500 })).toBe("errorGeneric");
    expect(errorKeyFor({ status: 409, code: "label.name_conflict" })).toBe(
      "errorLabelConflict",
    );
    expect(
      errorKeyFor({ status: 409, code: "canned_response.title_conflict" }),
    ).toBe("errorCannedConflict");
    expect(errorKeyFor({ status: 409, code: "sla.name_conflict" })).toBe(
      "errorSlaConflict",
    );
    expect(errorKeyFor({ status: 413, code: "inbox.export_too_large" })).toBe(
      "errorExportTooLarge",
    );
  });

  it("attributes reopen events to the right actor", () => {
    const visitorText =
      "Conversation reopened by a new visitor message. AI replies resumed.";
    const staffText =
      "Conversation reopened by a teammate. AI replies resumed.";
    expect(systemEventKey(visitorText, null)).toBe("reopen");
    // Legacy staff reopen: same text, but the staff user is the sender.
    expect(systemEventKey(visitorText, "user_1")).toBe("reopenStaff");
    expect(systemEventKey(staffText, "user_1")).toBe("reopenStaff");
    expect(systemEventKey("AI replies resumed.", "user_1")).toBe("resumeAi");
    // A merged conversation reopened by the customer waits for staff (#518).
    expect(
      systemEventKey(
        "Merged conversation reopened by a new visitor message: waiting for a teammate. AI replies paused.",
        null,
      ),
    ).toBe("reopenMerged");
    expect(systemEventKey("something else", null)).toBeUndefined();
  });
});

function failed(code: string | null, senderType = "human", template = false) {
  return {
    senderType,
    deliveryStatus: "failed",
    metadata: {
      ...(code ? { deliveryError: { code } } : {}),
      ...(template ? { whatsappTemplate: { name: "t" } } : {}),
    },
  };
}

describe("WhatsApp composer and delivery rules", () => {
  const open = { connectionId: "c1", windowOpen: true, optedOut: false };
  const closed = { ...open, windowOpen: false };

  it("offers a template only when the WhatsApp window is closed", () => {
    expect(composerModeFor(null)).toBe("reply");
    expect(composerModeFor(undefined)).toBe("reply");
    expect(composerModeFor(open)).toBe("reply");
    expect(composerModeFor(closed)).toBe("template");
    expect(composerModeFor({ ...open, optedOut: true })).toBe("reply");
  });

  it("maps delivery error codes to translated reasons", () => {
    expect(failureReasonKey("outside_service_window")).toBe("outsideWindow");
    expect(failureReasonKey("contact_opted_out")).toBe("optedOut");
    expect(failureReasonKey("delivery_unconfirmed")).toBe("unconfirmed");
    expect(failureReasonKey("access_token_missing")).toBe("credentials");
    expect(failureReasonKey("provider_failed")).toBe("generic");
    expect(failureReasonKey(null)).toBe("generic");
    expect(failureReasonKey("constructor")).toBe("generic");
    expect(deliveryErrorCode({ deliveryError: { code: "x" } })).toBe("x");
    expect(deliveryErrorCode(null)).toBeNull();
    expect(deliveryErrorCode({ deliveryError: { code: 1 } })).toBeNull();
  });

  it("decides the retry action for a failed reply", () => {
    expect(retryActionFor(failed("provider_failed"), open)).toBe("retry");
    expect(retryActionFor(failed(null, "agent"), open)).toBe("retry");
    expect(retryActionFor(failed("delivery_unconfirmed"), open)).toBe(
      "confirm",
    );
    expect(retryActionFor(failed("outside_service_window"), closed)).toBe(
      "none",
    );
    // The customer wrote again: the window is open, the reply can go.
    expect(retryActionFor(failed("outside_service_window"), open)).toBe(
      "retry",
    );
    const optedOut = { ...open, optedOut: true };
    expect(
      retryActionFor(failed("contact_opted_out", "human", true), optedOut),
    ).toBe("none");
    // The customer opted back in: the template can be retried.
    expect(
      retryActionFor(failed("contact_opted_out", "human", true), open),
    ).toBe("retry");
    // Current rules apply whatever failed before.
    expect(retryActionFor(failed("provider_failed"), closed)).toBe("none");
    expect(retryActionFor(failed("delivery_unconfirmed"), closed)).toBe("none");
    expect(
      retryActionFor(failed("provider_failed", "human", true), optedOut),
    ).toBe("none");
    // A template may go outside the window; free-form text to an opted-out
    // contact may go inside it.
    expect(
      retryActionFor(failed("provider_failed", "human", true), closed),
    ).toBe("retry");
    expect(retryActionFor(failed("provider_failed"), optedOut)).toBe("retry");
    expect(retryActionFor(failed("provider_failed", "visitor"), open)).toBe(
      "none",
    );
    expect(retryActionFor(failed("provider_failed"), null)).toBe("none");
    expect(
      retryActionFor({ ...failed(null), deliveryStatus: "sent" }, open),
    ).toBe("none");
  });

  it("re-sends failed Telegram replies, with a confirmation when unconfirmed", () => {
    const whatsapp = { connectionId: "c1", windowOpen: false, optedOut: true };
    expect(deliveryThreadOf({ channel: "whatsapp", whatsapp })).toBe(whatsapp);
    expect(deliveryThreadOf({ channel: "telegram", whatsapp: null })).toBe(
      TELEGRAM_THREAD,
    );
    expect(deliveryThreadOf({ channel: "widget", whatsapp: null })).toBeNull();
    expect(retryActionFor(failed("blocked"), TELEGRAM_THREAD)).toBe("retry");
    expect(
      retryActionFor(failed("delivery_unconfirmed"), TELEGRAM_THREAD),
    ).toBe("confirm");
    expect(telegramFailureReasonKey("blocked")).toBe("blocked");
    expect(telegramFailureReasonKey("unauthorized")).toBe("credentials");
    expect(telegramFailureReasonKey("channel_disconnected")).toBe("connection");
    expect(telegramFailureReasonKey("rate_limited")).toBe("rateLimited");
    expect(telegramFailureReasonKey("delivery_unconfirmed")).toBe(
      "unconfirmed",
    );
    expect(telegramFailureReasonKey("bad_request")).toBe("rejected");
    expect(telegramFailureReasonKey("provider_error")).toBe("generic");
    expect(telegramFailureReasonKey("toString")).toBe("generic");
    expect(telegramFailureReasonKey(null)).toBe("generic");
  });

  it("re-sends failed staff emails, with a confirmation when unconfirmed", () => {
    const thread = deliveryThreadOf({ channel: "email", whatsapp: null });
    expect(thread).toBe(EMAIL_THREAD);
    expect(deliveryProviderOf("email")).toBe("email");
    expect(retryActionFor(failed("refused"), thread)).toBe("retry");
    expect(retryActionFor(failed("delivery_unconfirmed"), thread)).toBe(
      "confirm",
    );
    expect(emailFailureReasonKey("refused")).toBe("refused");
    expect(emailFailureReasonKey("delivery_unconfirmed")).toBe("unconfirmed");
    expect(emailFailureReasonKey("channel_disconnected")).toBe("connection");
    expect(emailFailureReasonKey("no_recipient")).toBe("noRecipient");
    expect(emailFailureReasonKey("stale_pending")).toBe("stale");
    expect(emailFailureReasonKey("bounced_address")).toBe("bouncedAddress");
    expect(emailFailureReasonKey("bounced_blocked")).toBe("bouncedBlocked");
    expect(emailFailureReasonKey("bounced")).toBe("bounced");
    expect(emailFailureReasonKey("toString")).toBe("generic");
    expect(emailFailureReasonKey(null)).toBe("generic");
  });

  it("re-sends failed Messenger and Instagram replies only inside Meta's window", () => {
    const open = deliveryThreadOf({
      channel: "messenger",
      whatsapp: null,
      meta: { platform: "messenger", windowOpen: true },
    });
    const closed = deliveryThreadOf({
      channel: "instagram",
      whatsapp: null,
      meta: { platform: "instagram", windowOpen: false },
    });
    expect(open).toEqual({ windowOpen: true, optedOut: false });
    expect(retryActionFor(failed("unauthorized"), open)).toBe("retry");
    expect(retryActionFor(failed("delivery_unconfirmed"), open)).toBe(
      "confirm",
    );
    expect(retryActionFor(failed("unauthorized"), closed)).toBe("none");
    expect(deliveryProviderOf("messenger")).toBe("meta");
    expect(deliveryProviderOf("instagram")).toBe("meta");
    expect(deliveryProviderOf("telegram")).toBe("telegram");
    expect(deliveryProviderOf("whatsapp")).toBe("whatsapp");
    expect(metaFailureReasonKey("outside_service_window")).toBe(
      "outsideWindow",
    );
    expect(metaFailureReasonKey("recipient_unavailable")).toBe("unavailable");
    expect(metaFailureReasonKey("unauthorized")).toBe("credentials");
    expect(metaFailureReasonKey("channel_disconnected")).toBe("connection");
    expect(metaFailureReasonKey("provider_error")).toBe("generic");
    expect(metaFailureReasonKey("constructor")).toBe("generic");
  });

  it("previews a template with the values typed so far", () => {
    expect(renderTemplatePreview("Hi {{1}}, order {{2}}", ["Sara", ""])).toBe(
      "Hi Sara, order {{2}}",
    );
    expect(renderTemplatePreview("مرحبا {{1}}", ["  سارة "])).toBe(
      "مرحبا سارة",
    );
  });

  it("maps WhatsApp refusals to their own error messages", () => {
    expect(
      errorKeyFor({ status: 409, code: "whatsapp.outside_service_window" }),
    ).toBe("errorWindowClosed");
    expect(
      errorKeyFor({ status: 409, code: "meta.outside_service_window" }),
    ).toBe("errorMetaWindowClosed");
    expect(
      errorKeyFor({ status: 409, code: "whatsapp.contact_opted_out" }),
    ).toBe("errorOptedOut");
    expect(
      errorKeyFor({ status: 422, code: "whatsapp.template_parameters" }),
    ).toBe("errorTemplate");
  });
});

describe("thread action layout (#288)", () => {
  it("shows one primary and at most two more; the rest go to the menu", () => {
    expect(threadActionLayout(actionsFor("waiting"), false)).toEqual({
      primary: "takeover",
      visible: [],
      overflow: ["resolve", "resume-ai", "assign-me"],
    });
  });

  it("drops actions that do not apply", () => {
    expect(threadActionLayout(actionsFor("human_handling"), true)).toEqual({
      primary: "resume-ai",
      visible: [],
      overflow: ["resolve"],
    });
    expect(threadActionLayout(actionsFor("closed"), false)).toEqual({
      primary: "reopen",
      visible: [],
      overflow: ["assign-me"],
    });
  });

  it("has no primary when nothing applies", () => {
    expect(threadActionLayout(actionsFor("escalated"), true)).toEqual({
      primary: null,
      visible: [],
      overflow: [],
    });
  });
});

const sentence = (
  status: Parameters<typeof actionsFor>[0],
  assigneeId: string | null = null,
) => statusSentence({ status, assignee: { id: assigneeId } }, "me");

describe("statusSentence", () => {
  it("tells the reader apart from a teammate", () => {
    expect(sentence("human_handling", "me")).toBe("mine");
    expect(sentence("human_handling", "nora")).toBe("other");
    expect(sentence("human_handling")).toBe("human");
  });

  it("names no person while the agent answers or a customer waits", () => {
    expect(sentence("active", "me")).toBe("ai");
    expect(sentence("waiting", "nora")).toBe("waiting");
    expect(sentence("escalated")).toBe("external");
    expect(sentence("closed", "me")).toBe("closed");
  });
});

describe("handoverReasonKey", () => {
  it("knows the agent's three reasons and hides every other value", () => {
    expect(handoverReasonKey("user_request")).toBe("user_request");
    expect(handoverReasonKey("frustration_detected")).toBe(
      "frustration_detected",
    );
    expect(handoverReasonKey("unsupported_query")).toBe("unsupported_query");
    expect(handoverReasonKey("chatwoot:open")).toBeNull();
    expect(handoverReasonKey(null)).toBeNull();
  });
});

describe("viewCountLabel", () => {
  it("shows the capped server count as 99+", () => {
    expect(viewCountLabel(0)).toBe("0");
    expect(viewCountLabel(99)).toBe("99");
    expect(viewCountLabel(100)).toBe("99+");
  });
});

describe("isUnseenByVisitor (#1025)", () => {
  const WIDGET = { id: "c1", channel: "widget" };
  const reply = {
    id: "s1",
    conversationId: "c1",
    senderType: "human",
    deliveryStatus: "sent",
    metadata: null,
  };
  const visitor = { ...reply, id: "v1", senderType: "visitor" };

  it("is true for a staff reply the website or hosted chat has not loaded", () => {
    expect(isUnseenByVisitor(reply, WIDGET, [visitor, reply])).toBe(true);
    expect(
      isUnseenByVisitor(reply, { ...WIDGET, channel: "hosted" }, [
        visitor,
        reply,
      ]),
    ).toBe(true);
  });

  it("is false once loaded, or once the visitor wrote again", () => {
    const read = { ...reply, deliveryStatus: "read" };
    expect(isUnseenByVisitor(read, WIDGET, [visitor, read])).toBe(false);
    // Replies sent before this was recorded: the answer shows they were seen.
    expect(isUnseenByVisitor(reply, WIDGET, [reply, visitor])).toBe(false);
  });

  it("reads each merged conversation on its own", () => {
    // The thread also holds the messages of conversations merged into it.
    const merged = { ...reply, id: "s2", conversationId: "c2" };
    const mergedVisitor = { ...visitor, id: "v2", conversationId: "c2" };
    expect(isUnseenByVisitor(merged, WIDGET, [reply, merged])).toBe(false);
    expect(isUnseenByVisitor(reply, WIDGET, [reply, mergedVisitor])).toBe(true);
  });

  it("says nothing where it is not known", () => {
    expect(
      isUnseenByVisitor(reply, { ...WIDGET, channel: "email" }, [reply]),
    ).toBe(false);
    expect(
      isUnseenByVisitor(reply, { ...WIDGET, channel: "whatsapp" }, [reply]),
    ).toBe(false);
    const ai = { ...reply, senderType: "agent" };
    expect(isUnseenByVisitor(ai, WIDGET, [ai])).toBe(false);
    const emailed = {
      ...reply,
      metadata: { appointmentNotice: { channel: "email" } },
    };
    expect(isUnseenByVisitor(emailed, WIDGET, [emailed])).toBe(false);
  });
});
