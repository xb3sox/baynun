import { describe, expect, it } from "vitest";

import {
  buildCreateBody,
  buildRotateBody,
  buildWebhookUrl,
  canGoLive,
  canManageChannels,
  channelsErrorKey,
  connectionsForAgent,
  connectionsToAttach,
  deliveryKey,
  EMPTY_DRAFT,
  hasErrors,
  isPublicHttpsUrl,
  whatsappView,
  isValidSimulatorPhone,
  latestReply,
  modeKey,
  statusKey,
  stuckSendAction,
  stuckStateKey,
  toggleStatusPatch,
  validateConnectDraft,
  validateRotateDraft,
} from "./state";

const sandboxDraft = {
  ...EMPTY_DRAFT,
  agentId: "agt_1",
  phoneNumberId: "123456789012345",
};

describe("webhook url", () => {
  it("joins the public url and the callback path", () => {
    expect(buildWebhookUrl("https://baynun.app")).toBe(
      "https://baynun.app/api/whatsapp/webhook",
    );
    expect(buildWebhookUrl(" https://baynun.app/// ")).toBe(
      "https://baynun.app/api/whatsapp/webhook",
    );
  });

  it("flags urls Meta cannot reach", () => {
    expect(isPublicHttpsUrl("https://baynun.app/api/whatsapp/webhook")).toBe(
      true,
    );
    expect(isPublicHttpsUrl("http://baynun.app")).toBe(false);
    expect(isPublicHttpsUrl("https://localhost:3100")).toBe(false);
    expect(isPublicHttpsUrl("http://127.0.0.1:3100")).toBe(false);
    expect(isPublicHttpsUrl("nonsense")).toBe(false);
  });
});

describe("roles, status and mode", () => {
  it("allows admins and owners only", () => {
    expect(canManageChannels("owner")).toBe(true);
    expect(canManageChannels("admin")).toBe(true);
    expect(canManageChannels("member")).toBe(false);
    expect(canManageChannels(undefined)).toBe(false);
  });

  it("maps status and mode, defaulting unknown status to pending", () => {
    expect(statusKey("connected")).toBe("connected");
    expect(statusKey("disabled")).toBe("disabled");
    expect(statusKey("weird")).toBe("pending");
    expect(modeKey(true)).toBe("sandbox");
    expect(modeKey(false)).toBe("live");
  });

  it("allows going live only with both credentials saved", () => {
    expect(canGoLive({ hasAccessToken: true, hasAppSecret: true })).toBe(true);
    expect(canGoLive({ hasAccessToken: true, hasAppSecret: false })).toBe(
      false,
    );
    expect(canGoLive({ hasAccessToken: false, hasAppSecret: true })).toBe(
      false,
    );
  });

  it("toggles between disabled and pending", () => {
    expect(toggleStatusPatch("connected")).toEqual({ status: "disabled" });
    expect(toggleStatusPatch("pending")).toEqual({ status: "disabled" });
    expect(toggleStatusPatch("disabled")).toEqual({ status: "pending" });
  });
});

describe("connect form validation", () => {
  it("accepts a minimal sandbox draft", () => {
    expect(validateConnectDraft(sandboxDraft)).toEqual({});
  });

  it("requires the agent and a numeric phone number id", () => {
    const errors = validateConnectDraft({
      ...sandboxDraft,
      agentId: "",
      phoneNumberId: "12ab",
    });
    expect(errors).toEqual({ agentId: "required", phoneNumberId: "metaId" });
    expect(
      validateConnectDraft({ ...sandboxDraft, phoneNumberId: " " })
        .phoneNumberId,
    ).toBe("required");
  });

  it("requires every credential in live mode", () => {
    const errors = validateConnectDraft({ ...sandboxDraft, sandbox: false });
    expect(errors).toEqual({
      wabaId: "required",
      accessToken: "required",
      appSecret: "required",
    });
    expect(
      validateConnectDraft({
        ...sandboxDraft,
        sandbox: false,
        wabaId: "998877665544",
        accessToken: "EAAB-live-token",
        appSecret: "app-secret-1",
      }),
    ).toEqual({});
  });

  it("checks optional values when they are typed", () => {
    const errors = validateConnectDraft({
      ...sandboxDraft,
      wabaId: "abc",
      accessToken: "short",
      appSecret: "line\nbreak-secret",
      displayPhoneNumber: "9".repeat(33),
    });
    expect(errors).toEqual({
      wabaId: "metaId",
      accessToken: "secretShort",
      appSecret: "secretInvalid",
      displayPhoneNumber: "displayTooLong",
    });
  });
});

describe("request bodies", () => {
  it("leaves empty optional fields out and trims ids", () => {
    expect(
      buildCreateBody({
        ...sandboxDraft,
        phoneNumberId: " 123456789012345 ",
        displayPhoneNumber: " +966 50 000 0000 ",
      }),
    ).toEqual({
      agentId: "agt_1",
      phoneNumberId: "123456789012345",
      sandbox: true,
      displayPhoneNumber: "+966 50 000 0000",
    });
  });

  it("sends only the secrets that were typed when rotating", () => {
    expect(
      buildRotateBody({ accessToken: "", appSecret: "new-secret-1" }),
    ).toEqual({ appSecret: "new-secret-1" });
    expect(validateRotateDraft({ accessToken: "", appSecret: "" })).toEqual({
      accessToken: "required",
    });
    expect(validateRotateDraft({ accessToken: "x", appSecret: "" })).toEqual({
      accessToken: "secretShort",
    });
    expect(
      hasErrors(
        validateRotateDraft({ accessToken: "valid-token", appSecret: "" }),
      ),
    ).toBe(false);
  });
});

describe("error mapping", () => {
  it("maps codes before statuses", () => {
    expect(
      channelsErrorKey({ status: 409, code: "whatsapp.phone_number_taken" }),
    ).toBe("phoneTaken");
    expect(
      channelsErrorKey({ status: 409, code: "whatsapp.verify_token_taken" }),
    ).toBe("tokenTaken");
    expect(
      channelsErrorKey({ status: 422, code: "helpdesk.invalid_account" }),
    ).toBe("helpdeskAccount");
    expect(
      channelsErrorKey({ status: 422, code: "helpdesk.invalid_credentials" }),
    ).toBe("helpdeskCredentials");
    expect(
      channelsErrorKey({ status: 502, code: "helpdesk.unreachable" }),
    ).toBe("helpdeskUnreachable");
  });

  it("names each phone code failure (#760)", () => {
    expect(channelsErrorKey({ status: 422, code: "voice.wrong_code" })).toBe(
      "voiceWrongCode",
    );
    expect(channelsErrorKey({ status: 410, code: "voice.code_expired" })).toBe(
      "voiceCodeExpired",
    );
    expect(
      channelsErrorKey({ status: 429, code: "voice.too_many_attempts" }),
    ).toBe("voiceTooManyAttempts");
    expect(
      channelsErrorKey({ status: 429, code: "voice.code_recently_sent" }),
    ).toBe("voiceCodeRecentlySent");
    expect(
      channelsErrorKey({ status: 429, code: "voice.too_many_claims" }),
    ).toBe("voiceTooManyClaims");
  });

  it("maps statuses", () => {
    expect(channelsErrorKey({ status: 403 }, false)).toBe("verifyEmail");
    expect(channelsErrorKey({ status: 403 }, true)).toBe("forbidden");
    expect(channelsErrorKey({ status: 403 })).toBe("forbidden");
    expect(channelsErrorKey({ status: 404 })).toBe("notFound");
    expect(channelsErrorKey({ status: 409 })).toBe("conflict");
    expect(channelsErrorKey({ status: 422 })).toBe("invalid");
    expect(channelsErrorKey({ status: 429 })).toBe("rateLimited");
    expect(channelsErrorKey({ status: 500 })).toBe("generic");
    expect(channelsErrorKey({})).toBe("generic");
  });
});

describe("simulator helpers", () => {
  it("validates the phone like the API", () => {
    expect(isValidSimulatorPhone("+966500000123")).toBe(true);
    expect(isValidSimulatorPhone("966500000123")).toBe(true);
    expect(isValidSimulatorPhone("12345")).toBe(false);
    expect(isValidSimulatorPhone("+96650abc")).toBe(false);
  });

  it("finds the newest staff or AI message after the simulated one", () => {
    const messages = [
      { id: "m3", senderType: "agent", createdAt: "2026-01-01T10:00:03Z" },
      { id: "m1", senderType: "visitor", createdAt: "2026-01-01T10:00:01Z" },
      { id: "m2", senderType: "note", createdAt: "2026-01-01T10:00:02Z" },
    ];
    expect(latestReply(messages, "m1")?.id).toBe("m3");
    expect(latestReply(messages.slice(1), "m1")).toBeUndefined();
    expect(latestReply(messages, "m3")).toBeUndefined();
  });

  it("falls back to pending for unknown delivery states", () => {
    expect(deliveryKey("read")).toBe("read");
    expect(deliveryKey("???")).toBe("pending");
  });

  it("filters connections by routed agent", () => {
    const list = [{ agentId: "a" }, { agentId: "b" }, { agentId: "a" }];
    expect(connectionsForAgent(list, "a")).toHaveLength(2);
  });

  it("lists the connections another agent answers, to attach here", () => {
    const list = [
      { id: "1", agentId: "a" },
      { id: "2", agentId: "b" },
      { id: "3", agentId: "c" },
    ];
    expect(connectionsToAttach(list, "a").map((c) => c.id)).toEqual(["2", "3"]);
    expect(connectionsToAttach([], "a")).toEqual([]);
  });
});

describe("stuck sends", () => {
  const send = {
    senderType: "agent",
    state: "failed",
    errorCode: "provider_failed",
    isTemplate: false,
    connectionId: "con_1",
    windowOpen: true,
    optedOut: false,
  };

  it("offers a replay only for failed sends the API would accept now", () => {
    expect(stuckSendAction(send)).toBe("retry");
    expect(
      stuckSendAction({
        ...send,
        state: "unconfirmed",
        errorCode: "delivery_unconfirmed",
      }),
    ).toBe("confirm");
    expect(stuckSendAction({ ...send, state: "awaiting_confirmation" })).toBe(
      "none",
    );
    expect(stuckSendAction({ ...send, state: "retrying" })).toBe("none");
    expect(stuckSendAction({ ...send, windowOpen: false })).toBe("none");
    expect(
      stuckSendAction({ ...send, isTemplate: true, windowOpen: false }),
    ).toBe("retry");
    expect(stuckSendAction({ ...send, isTemplate: true, optedOut: true })).toBe(
      "none",
    );
  });

  it("maps states to translation keys", () => {
    expect(stuckStateKey("awaiting_confirmation")).toBe("awaitingConfirmation");
    expect(stuckStateKey("unconfirmed")).toBe("unconfirmed");
    expect(stuckStateKey("???")).toBe("failed");
  });
});

describe("whatsappView (#849)", () => {
  const cached = { connections: [{ id: "c1" }], simulatorEnabled: true };

  it("shows nothing while the flag is off, even with cached connections", () => {
    expect(whatsappView(false, cached)).toEqual({
      connections: [],
      simulatorEnabled: false,
    });
  });

  it("shows the connections and simulator once the flag is on", () => {
    expect(whatsappView(true, cached)).toEqual(cached);
    expect(whatsappView(true, undefined)).toEqual({
      connections: [],
      simulatorEnabled: false,
    });
  });
});
