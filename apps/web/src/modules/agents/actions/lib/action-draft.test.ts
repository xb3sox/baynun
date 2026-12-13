import { describe, expect, it } from "vitest";

import {
  actionNameFrom,
  buildActionPayload,
  emptyActionDraft,
  isTestInputLocked,
  parseTestArgs,
  validateActionDraft,
} from "./action-draft";

import type { ActionDraft } from "./action-draft";

const draft = (patch: Partial<ActionDraft> = {}): ActionDraft => ({
  ...emptyActionDraft(),
  displayName: "Check order",
  description: "Looks up an order by its number",
  url: "https://api.example.com/orders/{{orderId}}",
  params: [{ key: "orderId", type: "string", description: "Order number" }],
  ...patch,
});

describe("actionNameFrom", () => {
  it("slugs a display name", () => {
    expect(actionNameFrom("Check Order Status!", "x1")).toBe(
      "check_order_status",
    );
  });

  it("falls back when the name has no latin letters", () => {
    expect(actionNameFrom("حالة الطلب", "k9")).toBe("action_k9");
  });
});

describe("validateActionDraft", () => {
  it("accepts a complete draft", () => {
    expect(validateActionDraft(draft())).toEqual({});
  });

  it("requires a name and description", () => {
    expect(validateActionDraft(draft({ displayName: " " })).displayName).toBe(
      "required",
    );
    expect(validateActionDraft(draft({ description: "" })).description).toBe(
      "required",
    );
  });

  it("requires https and a static host", () => {
    expect(validateActionDraft(draft({ url: "http://a.com" })).url).toBe("url");
    expect(
      validateActionDraft(draft({ url: "https://{{host}}.com/x" })).url,
    ).toBe("url");
  });

  it("rejects a URL fragment, which would swallow query params", () => {
    expect(
      validateActionDraft(draft({ url: "https://a.com/orders#v2" })).url,
    ).toBe("url");
  });

  // Mirrors the API's `validateHttpActionConfig` port tests (#411).
  it("accepts an explicit port and allowlists the hostname only", () => {
    const url = "https://api.example.com:8443/orders/{{orderId}}";
    expect(validateActionDraft(draft({ url }))).toEqual({});
    const { config } = buildActionPayload(draft({ url }), "x");
    expect(config.urlTemplate).toBe(url);
    expect(config.allowedHosts).toEqual(["api.example.com"]);
  });

  it.each([
    "https://api.example.com:{{orderId}}/orders",
    "https://api.example.com:99999/orders/{{orderId}}",
    "https://[::1]:8443/orders/{{orderId}}",
  ])("rejects a variable or invalid port: %s", (url) => {
    expect(validateActionDraft(draft({ url })).url).toBe("url");
  });

  it("flags URL placeholders that are not parameters", () => {
    expect(
      validateActionDraft(draft({ url: "https://a.com/{{missing}}" })).url,
    ).toBe("placeholder");
  });

  it("flags bad and duplicate parameter keys", () => {
    expect(
      validateActionDraft(
        draft({
          params: [
            { key: "orderId", type: "string", description: "" },
            { key: "orderId", type: "number", description: "" },
          ],
        }),
      ).params,
    ).toBe("duplicate");
    expect(
      validateActionDraft(
        draft({
          url: "https://a.com",
          params: [{ key: "1bad", type: "string", description: "" }],
        }),
      ).params,
    ).toBe("key");
  });
});

describe("buildActionPayload", () => {
  it("builds a read GET action with query params and no approval", () => {
    const payload = buildActionPayload(
      draft({
        url: "https://api.example.com/orders/{{orderId}}",
        params: [
          { key: "orderId", type: "string", description: "Order number" },
          { key: "limit", type: "number", description: "" },
        ],
      }),
      "x1",
    );
    expect(payload).toEqual({
      name: "check_order",
      displayName: "Check order",
      description: "Looks up an order by its number",
      riskLevel: "read",
      requiresApproval: false,
      enabled: false,
      inputSchema: {
        properties: {
          orderId: {
            type: "string",
            required: true,
            description: "Order number",
          },
          limit: { type: "number", required: true },
        },
      },
      config: {
        kind: "http_action",
        method: "GET",
        urlTemplate:
          "https://api.example.com/orders/{{orderId}}?limit={{limit}}",
        allowedHosts: ["api.example.com"],
      },
    });
  });

  it("sends body params and a vault secret for write actions", () => {
    const payload = buildActionPayload(
      draft({
        method: "POST",
        url: "https://api.example.com/orders/{{orderId}}/cancel",
        params: [
          { key: "orderId", type: "string", description: "" },
          { key: "notify", type: "boolean", description: "" },
        ],
        isWrite: true,
        secretName: "CRM_API_KEY",
      }),
      "x1",
    );
    expect(payload.riskLevel).toBe("mutation");
    expect(payload.requiresApproval).toBe(true);
    expect(payload.config).toEqual({
      kind: "http_action",
      method: "POST",
      urlTemplate: "https://api.example.com/orders/{{orderId}}/cancel",
      allowedHosts: ["api.example.com"],
      headers: { Authorization: "Bearer {{secret:CRM_API_KEY}}" },
      bodyTemplate: { notify: "{{notify}}" },
    });
  });

  it("marks any non-GET method as a write even when unticked", () => {
    expect(
      buildActionPayload(draft({ method: "PATCH", isWrite: false }), "x1")
        .riskLevel,
    ).toBe("mutation");
  });
});

describe("parseTestArgs", () => {
  const params = [
    { key: "q", type: "string" as const, description: "" },
    { key: "n", type: "number" as const, description: "" },
    { key: "b", type: "boolean" as const, description: "" },
  ];

  it("coerces typed values", () => {
    expect(parseTestArgs(params, { q: "hi", n: "3", b: "true" })).toEqual({
      ok: true,
      args: { q: "hi", n: 3, b: true },
    });
  });

  it("reports the first bad value", () => {
    expect(parseTestArgs(params, { q: "", n: "3", b: "false" })).toEqual({
      ok: false,
      key: "q",
    });
    expect(parseTestArgs(params, { q: "a", n: "x", b: "false" })).toEqual({
      ok: false,
      key: "n",
    });
  });
});

describe("isTestInputLocked", () => {
  it("freezes the inputs while a call runs or waits for confirmation", () => {
    expect(isTestInputLocked({ busy: true, status: undefined })).toBe(true);
    expect(isTestInputLocked({ busy: false, status: "pending_approval" })).toBe(
      true,
    );
  });

  it("lets a finished or fresh test be edited again", () => {
    expect(isTestInputLocked({ busy: false, status: undefined })).toBe(false);
    expect(isTestInputLocked({ busy: false, status: "executed" })).toBe(false);
    expect(isTestInputLocked({ busy: false, status: "failed" })).toBe(false);
  });
});
