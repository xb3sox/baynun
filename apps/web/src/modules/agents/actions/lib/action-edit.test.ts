import { describe, expect, it } from "vitest";

import { validateActionDraft } from "./action-draft";
import { buildActionPatch, draftFromAction } from "./action-edit";

import type { ActionDraft } from "./action-draft";
import type { AgentAction } from "./actions-api";

/** Set up through the API, with everything the form does not show. */
const RICH: AgentAction = {
  id: "tool_1",
  name: "book_slot",
  displayName: "Book a slot",
  description: "The customer wants a visit",
  kind: "http_action",
  riskLevel: "mutation",
  requiresApproval: true,
  enabled: true,
  inputSchema: {
    properties: {
      branch: { type: "enum", required: true, enumValues: ["Riyadh"] },
      phone: { type: "string", required: false, minLength: 9, maxLength: 15 },
      seats: { type: "number", required: true, min: 1, max: 8 },
      note: { type: "string", description: "Never sent" },
    },
  },
  config: {
    kind: "http_action",
    method: "POST",
    urlTemplate: "https://api.example.com/{{branch}}/slots?v=2",
    allowedHosts: ["*.example.com"],
    headers: {
      authorization: "Bearer {{secret:CRM_API_KEY}}",
      "X-Seats": "{{arg:seats}}",
    },
    bodyTemplate: {
      booking: { contact: "{{phone}}", tags: ["web", "{{phone}}"] },
      source: "baynun",
    },
    timeoutMs: 12_000,
    maxResponseBytes: 4096,
    secretId: "secret_1",
    responseSchema: { properties: { ok: { type: "boolean" } } },
  },
  createdAt: "2026-12-01T00:00:00.000Z",
};

const GET_ACTION: AgentAction = {
  ...RICH,
  riskLevel: "read",
  requiresApproval: false,
  inputSchema: {
    properties: {
      orderId: { type: "string", required: true },
      limit: { type: "number", required: true },
    },
  },
  config: {
    kind: "http_action",
    method: "GET",
    urlTemplate: "https://api.example.com/orders/{{orderId}}?limit={{limit}}",
    allowedHosts: ["api.example.com"],
  },
};

const edit = (action: AgentAction, patch: Partial<ActionDraft>) =>
  buildActionPatch({ ...draftFromAction(action), ...patch }, action);

/** The same rows, with one of them changed. */
const rows = (
  action: AgentAction,
  key: string,
  patch: Partial<ActionDraft["params"][number]>,
) =>
  draftFromAction(action).params.map((param) =>
    param.key === key ? { ...param, ...patch } : param,
  );

describe("buildActionPatch", () => {
  it.each([RICH, GET_ACTION])(
    "sends nothing when nothing changed",
    (action) => {
      expect(validateActionDraft(draftFromAction(action))).toEqual({});
      expect(edit(action, {})).toEqual({});
    },
  );

  it("sends only the new name, and never the switch or the machine name", () => {
    expect(edit(RICH, { displayName: " Book a visit " })).toEqual({
      displayName: "Book a visit",
    });
  });

  it("keeps what the form does not show when the address changes", () => {
    const urlTemplate = "https://api.example.com/v3/{{branch}}";
    expect(edit(RICH, { url: urlTemplate })).toEqual({
      config: { ...RICH.config, urlTemplate },
    });
  });

  it("allows the new host only, once the host changes", () => {
    const patch = edit(RICH, { url: "https://api.other.com/{{branch}}" });
    expect(patch.config?.allowedHosts).toEqual(["api.other.com"]);
  });

  it("does not add the query twice, and adds a new detail once", () => {
    const params = [
      ...draftFromAction(GET_ACTION).params,
      { key: "page", type: "number" as const, description: "" },
    ];
    const patch = edit(GET_ACTION, { params });
    expect(patch.config?.urlTemplate).toBe(
      "https://api.example.com/orders/{{orderId}}?limit={{limit}}&page={{page}}",
    );
    expect(patch.inputSchema?.properties.page).toEqual({
      type: "number",
      required: true,
    });
  });

  it("adds a new detail to a hand-made body without rebuilding it", () => {
    const params = [
      ...draftFromAction(RICH).params,
      { key: "day", type: "string" as const, description: "" },
    ];
    expect(edit(RICH, { params }).config?.bodyTemplate).toEqual({
      ...RICH.config.bodyTemplate,
      day: "{{day}}",
    });
  });

  it("follows a renamed detail into the body and the headers", () => {
    const patch = edit(RICH, {
      params: rows(RICH, "phone", { key: "mobile" }),
    });
    expect(patch.config?.bodyTemplate).toEqual({
      booking: { contact: "{{mobile}}", tags: ["web", "{{mobile}}"] },
      source: "baynun",
    });
    expect(patch.inputSchema?.properties.mobile).toEqual(
      RICH.inputSchema.properties.phone,
    );
    const seats = edit(RICH, {
      params: rows(RICH, "seats", { key: "people" }),
    });
    expect(seats.config?.headers?.["X-Seats"]).toBe("{{arg:people}}");
    expect(seats.config?.bodyTemplate).toEqual(RICH.config.bodyTemplate);
  });

  it("takes a removed detail out of the body", () => {
    const params = draftFromAction(RICH).params.filter(
      ({ key }) => key !== "phone",
    );
    expect(edit(RICH, { params }).config?.bodyTemplate).toEqual({
      booking: { tags: ["web"] },
      source: "baynun",
    });
  });

  it("takes a removed detail's header out, and keeps the others", () => {
    const params = draftFromAction(RICH).params.filter(
      ({ key }) => key !== "seats",
    );
    expect(edit(RICH, { params }).config?.headers).toEqual({
      authorization: "Bearer {{secret:CRM_API_KEY}}",
    });
  });

  it("does not add a detail that a header already sends", () => {
    const action = {
      ...RICH,
      config: { ...RICH.config, bodyTemplate: { seats: "{{seats}}" } },
    };
    const patch = edit(action, { method: "GET", isWrite: false });
    expect(patch.config?.urlTemplate).toBe(RICH.config.urlTemplate);
  });

  it("drops the old limits only when the type changes", () => {
    const limits = edit(RICH, {
      params: rows(RICH, "seats", { description: "How many" }),
    });
    expect(limits.inputSchema?.properties.seats).toEqual({
      type: "number",
      required: true,
      min: 1,
      max: 8,
      description: "How many",
    });
    expect(limits.config).toBeUndefined();
    const text = edit(RICH, {
      params: rows(RICH, "seats", { type: "string" }),
    });
    expect(text.inputSchema?.properties.seats).toEqual({
      type: "string",
      required: true,
    });
  });

  it("removes only the key's own header", () => {
    const { headers, secretId, ...rest } = RICH.config;
    expect(secretId).toBe("secret_1");
    expect(edit(RICH, { secretName: "" }).config).toEqual({
      ...rest,
      headers: { "X-Seats": headers?.["X-Seats"] },
    });
  });

  it("puts another key in the same header", () => {
    const patch = edit(RICH, { secretName: "NEW_KEY" });
    expect(patch.config?.headers).toEqual({
      authorization: "Bearer {{secret:NEW_KEY}}",
      "X-Seats": "{{arg:seats}}",
    });
    expect(patch.config).not.toHaveProperty("secretId");
  });

  it("moves the body into the query when the method becomes GET", () => {
    const patch = edit(RICH, { method: "GET", isWrite: false });
    expect(patch.config).not.toHaveProperty("bodyTemplate");
    expect(patch.config?.urlTemplate).toBe(
      "https://api.example.com/{{branch}}/slots?v=2&phone={{phone}}",
    );
    expect(patch).toMatchObject({ riskLevel: "read", requiresApproval: false });
  });

  it("asks for a confirmation once the action changes data", () => {
    expect(edit(GET_ACTION, { isWrite: true })).toEqual({
      riskLevel: "mutation",
      requiresApproval: true,
    });
  });
});
