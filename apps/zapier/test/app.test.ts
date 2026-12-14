/**
 * Issue #495: the Zapier app, run offline against recorded Wasil API
 * fixtures. `fetch` is stubbed to fail, so neither Wasil production nor
 * Zapier can be reached from CI.
 */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { sampleWebhookEvent } from "@workspace/api/webhook-events";

import app from "../index.js";
import { SIGNATURE_TOLERANCE_SECONDS } from "../src/triggers.js";
import { createReplayZ, fixtures } from "./replay";

import type { Action, Bundle } from "../src/types";

const KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;

function bundle(overrides: Partial<Bundle> = {}): Bundle {
  return {
    authData: { apiKey: fixtures.apiKey },
    inputData: {},
    ...overrides,
  };
}

function run(bundleData: Bundle) {
  return createReplayZ(bundleData, app.beforeRequest);
}

function trigger(key: string): Action {
  const found = app.triggers[key];
  if (!found) throw new Error(`No trigger ${key}`);
  return found;
}

function create(key: string): Action {
  const found = app.creates[key];
  if (!found) throw new Error(`No create ${key}`);
  return found;
}

/** Wasil's format: `t=<unix seconds>,v1=<HMAC-SHA256 of "<t>.<body>">`. */
function signDelivery(t: number, key: string, body: string): string {
  const digest = createHmac("sha256", key).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${digest}`;
}

/** A delivery as Wasil sends it: raw body plus its signature header. */
function signedBundle(payload: unknown, secret = "whsec_fixture"): Bundle {
  const content = JSON.stringify(payload);
  const now = Math.floor(Date.now() / 1000);
  return bundle({
    subscribeData: { id: "hook_fixture", secret },
    rawRequest: {
      headers: { "Http-X-Wasil-Signature": signDelivery(now, secret, content) },
      content,
    },
    cleanedRequest: payload,
  });
}

const HOOK_TRIGGERS = {
  new_conversation: "conversation.created",
  new_lead: "lead.created",
  conversation_handed_off: "conversation.handed_off",
  conversation_resolved: "conversation.resolved",
} as const;

describe("Wasil Zapier app (issue #495)", () => {
  beforeAll(() => {
    vi.stubGlobal("fetch", () => {
      throw new Error("Network is off in tests");
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("has valid keys, labels and samples", () => {
    const actions = [
      ...Object.entries(app.triggers),
      ...Object.entries(app.creates),
    ];
    for (const [key, action] of actions) {
      expect(action.key).toBe(key);
      expect(key).toMatch(KEY_PATTERN);
      expect(action.noun).toBeTruthy();
      expect(action.display.label).toBeTruthy();
      expect(action.display.description.length).toBeGreaterThan(10);
      expect(action.operation.sample).toBeTypeOf("object");
    }
    expect(Object.keys(app.triggers)).toEqual(
      expect.arrayContaining(Object.keys(HOOK_TRIGGERS)),
    );
    expect(Object.keys(app.creates)).toEqual([
      "send_message",
      "add_knowledge_text",
    ]);
  });

  it("tests the API key and names the connection after the workspace", async () => {
    const data = bundle();
    const z = run(data);
    const me = await app.authentication.test(z, data);
    expect(me).toMatchObject({ workspace: { name: "Acme Store" } });
    // Zapier hands the test result to the label as `inputData`.
    expect(
      app.authentication.connectionLabel(
        z,
        bundle({ inputData: me as Record<string, unknown> }),
      ),
    ).toBe("Acme Store");
    expect(app.authentication.connectionLabel(z, bundle())).toBe("Wasil");
    expect(z.sent[0]?.headers?.Authorization).toBe(`Bearer ${fixtures.apiKey}`);
  });

  it("subscribes and unsubscribes a REST hook", async () => {
    const operation = trigger("new_lead").operation;
    const subscribeBundle = bundle({
      targetUrl: "https://hooks.zapier.com/hooks/standard/1/abc",
    });
    const subscribed = await operation.performSubscribe?.(
      run(subscribeBundle),
      subscribeBundle,
    );
    expect(subscribed).toMatchObject({ id: "hook_fixture" });

    const unsubscribeBundle = bundle({
      subscribeData: subscribed as { id: string },
    });
    const z = run(unsubscribeBundle);
    await expect(
      operation.performUnsubscribe?.(z, unsubscribeBundle),
    ).resolves.toEqual({ deleted: true });
    expect(z.sent[0]?.method).toBe("DELETE");

    // Removed in Wasil already: turning the Zap off still works.
    const goneBundle = bundle({ subscribeData: { id: "hook_gone" } });
    await expect(
      operation.performUnsubscribe?.(run(goneBundle), goneBundle),
    ).resolves.toEqual({ deleted: false });
  });

  it("turns a delivered event into one flat item", async () => {
    const delivered = {
      id: "evt_123",
      type: "lead.created",
      createdAt: "2026-12-08T10:00:00.000Z",
      workspaceId: "ws_fixture",
      data: { leadId: "lead_1", email: "sara@example.com" },
    };
    const data = signedBundle(delivered);
    await expect(
      trigger("new_lead").operation.perform(run(data), data),
    ).resolves.toEqual([
      {
        id: "evt_123",
        event: "lead.created",
        createdAt: "2026-12-08T10:00:00.000Z",
        workspaceId: "ws_fixture",
        leadId: "lead_1",
        email: "sara@example.com",
      },
    ]);
    const bad = signedBundle({ hello: "world" });
    await expect(
      trigger("new_lead").operation.perform(run(bad), bad),
    ).rejects.toThrow(/not a webhook event/);
  });

  it("only triggers on deliveries signed with the hook's secret", async () => {
    const secret = "whsec_fixture";
    const body = JSON.stringify({
      id: "evt_signed",
      type: "lead.created",
      createdAt: "2026-12-08T10:00:00.000Z",
      workspaceId: "ws_fixture",
      data: { leadId: "lead_1" },
    });
    const now = Math.floor(Date.now() / 1000);
    const deliver = (headers: Record<string, string>, content = body) => {
      const data = bundle({
        subscribeData: { id: "hook_fixture", secret },
        rawRequest: { headers, content },
        cleanedRequest: JSON.parse(content),
      });
      return trigger("new_lead").operation.perform(run(data), data);
    };

    // Zapier passes headers with an `Http-` prefix.
    await expect(
      deliver({ "Http-X-Wasil-Signature": signDelivery(now, secret, body) }),
    ).resolves.toEqual([
      expect.objectContaining({ id: "evt_signed", leadId: "lead_1" }),
    ]);

    const forged = body.replace("lead_1", "lead_forged");
    const refused = [
      deliver({}),
      deliver({
        "Http-X-Wasil-Signature": signDelivery(now, "whsec_other", body),
      }),
      deliver(
        { "Http-X-Wasil-Signature": signDelivery(now, secret, body) },
        forged,
      ),
      deliver({
        "Http-X-Wasil-Signature": signDelivery(
          now - SIGNATURE_TOLERANCE_SECONDS - 60,
          secret,
          body,
        ),
      }),
      deliver({ "Http-X-Wasil-Signature": "t=abc,v1=nothex" }),
    ];
    for (const result of refused) await expect(result).resolves.toEqual([]);

    // A hook without a stored secret (never returned by subscribe) cannot
    // prove anything: its deliveries are dropped, not trusted.
    const unsigned = bundle({
      subscribeData: { id: "hook_fixture" },
      rawRequest: { headers: {}, content: body },
      cleanedRequest: JSON.parse(body),
    });
    await expect(
      trigger("new_lead").operation.perform(run(unsigned), unsigned),
    ).resolves.toEqual([]);
  });

  it("triggers once per event id and hook, even when redelivered (issue #771)", async () => {
    const event = {
      id: `evt_dedupe_${Date.now()}`,
      type: "lead.created",
      createdAt: "2026-12-08T10:00:00.000Z",
      workspaceId: "ws_fixture",
      data: { leadId: "lead_1" },
    };
    const deliver = (data: Bundle, z = run(data)) =>
      trigger("new_lead").operation.perform(z, data);

    // A retry (freshly signed) or a replay of the same event: one Zap run.
    await expect(deliver(signedBundle(event))).resolves.toHaveLength(1);
    await expect(deliver(signedBundle(event))).resolves.toEqual([]);

    // Another Zap subscribed to the same event still gets it.
    const otherHook = signedBundle(event);
    otherHook.subscribeData = { ...otherHook.subscribeData, id: "hook_other" };
    await expect(deliver(otherHook)).resolves.toHaveLength(1);

    // A forged copy is refused before it can mark the event as seen.
    const fresh = { ...event, id: `${event.id}_fresh` };
    const forged = signedBundle(fresh, "whsec_wrong");
    forged.subscribeData = { id: "hook_fixture", secret: "whsec_fixture" };
    await expect(deliver(forged)).resolves.toEqual([]);
    await expect(deliver(signedBundle(fresh))).resolves.toHaveLength(1);
  });

  it("remembers seen events in Zapier's shared cache, across instances (issue #771)", async () => {
    const store = new Map<string, { value: unknown; ttl?: number }>();
    const cache = {
      get: async (key: string) => store.get(key)?.value ?? null,
      set: async (key: string, value: unknown, ttl?: number) => {
        store.set(key, { value, ttl });
        return true;
      },
    };
    const event = {
      id: `evt_cache_${Date.now()}`,
      type: "lead.created",
      createdAt: "2026-12-08T10:00:00.000Z",
      workspaceId: "ws_fixture",
      data: { leadId: "lead_1" },
    };
    const deliver = (data: Bundle) =>
      trigger("new_lead").operation.perform(
        Object.assign(run(data), { cache }),
        data,
      );

    await expect(deliver(signedBundle(event))).resolves.toHaveLength(1);
    const [entry] = [...store.values()];
    // Kept for the whole replay window (timestamps may be ahead or behind).
    expect(entry?.ttl).toBe(2 * SIGNATURE_TOLERANCE_SECONDS);
    for (const key of store.keys()) expect(key).toContain(event.id);
    await expect(deliver(signedBundle(event))).resolves.toEqual([]);
    // The shared cache is the source of truth, not this instance's memory.
    store.clear();
    await expect(deliver(signedBundle(event))).resolves.toHaveLength(1);
  });

  it.each(Object.entries(HOOK_TRIGGERS))(
    "%s lists a sample for %s, matching the API and its static sample",
    async (key, event) => {
      const operation = trigger(key).operation;
      const data = bundle();
      const items = (await operation.performList?.(run(data), data)) as Record<
        string,
        unknown
      >[];
      expect(items).toHaveLength(1);
      expect(items[0]?.event).toBe(event);
      // Same keys as the static sample Zapier shows offline.
      expect(Object.keys(items[0] ?? {}).sort()).toEqual(
        Object.keys(operation.sample).sort(),
      );

      // The recording is what the API serves today.
      const recorded = fixtures.interactions.find(
        (i) =>
          i.request.path === "/api/v1/hooks/sample" &&
          i.request.query?.event === event,
      );
      expect(recorded?.response.body).toEqual([sampleWebhookEvent(event)]);
    },
  );

  it("lists agents for the dropdown", async () => {
    const data = bundle();
    await expect(
      trigger("agent_list").operation.perform(run(data), data),
    ).resolves.toEqual([
      { id: "agt_fixture", name: "Support", status: "active" },
    ]);
    expect(trigger("agent_list").display.hidden).toBe(true);
  });

  it("sends a message and returns the answer", async () => {
    const data = bundle({
      inputData: {
        agentId: "agt_fixture",
        message: "When do you open?",
        language: "en",
      },
    });
    await expect(
      create("send_message").operation.perform(run(data), data),
    ).resolves.toMatchObject({ answer: "We open at 9." });
  });

  it("adds text to knowledge and surfaces API errors", async () => {
    const data = bundle({
      inputData: {
        agentId: "agt_fixture",
        name: "Opening hours",
        text: "We open at 9 and close at 5.",
      },
    });
    await expect(
      create("add_knowledge_text").operation.perform(run(data), data),
    ).resolves.toEqual({
      sourceId: "src_fixture",
      jobId: "job_fixture",
      status: "queued",
    });

    const refused = bundle({
      inputData: { agentId: "agt_fixture", name: "Too much", text: "x" },
    });
    await expect(
      create("add_knowledge_text").operation.perform(run(refused), refused),
    ).rejects.toThrow(/403.*api\.forbidden/);
  });
});
