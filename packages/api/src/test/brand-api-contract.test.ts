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
 * The rename to Baynun (#826, #945) reaches code-only strings, including the
 * names integrators verify and route on.
 */
describe("brand in code-only strings (#826)", () => {
  it("names the webhook headers and API key prefix after Baynun", () => {
    expect([
      WEBHOOK_SIGNATURE_HEADER,
      WEBHOOK_EVENT_ID_HEADER,
      WEBHOOK_EVENT_TYPE_HEADER,
      FRESHDESK_SECRET_HEADER,
      API_KEY_PREFIX,
    ]).toEqual([
      "X-Baynun-Signature",
      "X-Baynun-Event-Id",
      "X-Baynun-Event-Type",
      "x-baynun-webhook-secret",
      "baynun_",
    ]);
  });

  it("names the product Baynun in the assistant prompt and demo workspace", () => {
    const prompt = buildAssistantSystemPrompt("en", new Date(0));
    expect(prompt).toContain(`workspace assistant of ${BRAND.name}`);
    expect(prompt).not.toMatch(/\b[W]asil\b/);
    expect(DEMO_WORKSPACE_NAME).toBe(`${BRAND.name} demo bots`);
  });
});
