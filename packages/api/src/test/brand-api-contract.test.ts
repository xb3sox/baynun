import { describe, expect, it } from "vitest";

import { BRAND } from "@workspace/shared/constants";

import { buildAssistantSystemPrompt } from "../modules/assistant/service";
import { DEMO_WORKSPACE_NAME } from "../modules/demo/config";
import { FRESHDESK_SECRET_HEADER } from "../modules/escalation/freshdesk-adapter";
import { API_KEY_PREFIX } from "../modules/public-api/api-keys";
import {
  WEBHOOK_EVENT_ID_HEADER,
  WEBHOOK_EVENT_TYPE_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from "../modules/webhooks/outbox";

/**
 * The rename to Baynun (#826) reaches code-only strings, but the names
 * integrators already verify and route on stay as they are.
 */
describe("brand in code-only strings (#826)", () => {
  it("keeps the webhook headers and API key prefix as an API contract", () => {
    expect([
      WEBHOOK_SIGNATURE_HEADER,
      WEBHOOK_EVENT_ID_HEADER,
      WEBHOOK_EVENT_TYPE_HEADER,
      FRESHDESK_SECRET_HEADER,
      API_KEY_PREFIX,
    ]).toEqual([
      "X-Wasil-Signature",
      "X-Wasil-Event-Id",
      "X-Wasil-Event-Type",
      "x-wasil-webhook-secret",
      "wasil_",
    ]);
  });

  it("names the product Baynun in the assistant prompt and demo workspace", () => {
    const prompt = buildAssistantSystemPrompt("en", new Date(0));
    expect(prompt).toContain(`workspace assistant of ${BRAND.name}`);
    expect(prompt).not.toMatch(/\bWasil\b/);
    expect(DEMO_WORKSPACE_NAME).toBe(`${BRAND.name} demo bots`);
  });
});
