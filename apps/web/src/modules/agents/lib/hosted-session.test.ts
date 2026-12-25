// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createHostedSession } from "./hosted-session";

const KEY = "baynun_session_hosted_agent-1";
const DAY = 24 * 60 * 60 * 1000;

/** The device's storage, shared by its tabs. */
const device = new Map<string, string>();
const storage = {
  getItem: (key: string) => device.get(key) ?? null,
  setItem: (key: string, value: string) => void device.set(key, value),
  removeItem: (key: string) => void device.delete(key),
};
const useStorage = (value: unknown) =>
  Object.defineProperty(window, "localStorage", { value, configurable: true });

const removed = (key: string | null, conversationId = "conv-1") =>
  new StorageEvent("storage", {
    key,
    oldValue: JSON.stringify({ conversationId }),
    newValue: null,
  });

describe("hosted chat session (#1025)", () => {
  beforeEach(() => {
    device.clear();
    useStorage(storage);
    vi.useRealTimers();
  });

  it("is there again for a new tab on the same device", () => {
    createHostedSession("agent-1").save("conv-1", "token-1");
    expect(createHostedSession("agent-1").get()).toMatchObject({
      conversationId: "conv-1",
      token: "token-1",
    });
  });

  it("keeps only the conversation, its token and the time on the device", () => {
    const session = createHostedSession("agent-1");
    session.visitorId();
    session.save("conv-1", "token-1");
    expect([...device.keys()]).toEqual([KEY]);
    expect(
      Object.keys(
        JSON.parse(device.get(KEY) ?? "{}") as Record<string, unknown>,
      ).sort(),
    ).toEqual(["conversationId", "savedAt", "token"]);
  });

  it("belongs to one agent, and not to that agent's website widget", () => {
    device.set(
      "baynun_session_agent-1",
      JSON.stringify({ conversationId: "w", token: "t", savedAt: Date.now() }),
    );
    createHostedSession("agent-2").save("conv-2", "token-2");
    expect(createHostedSession("agent-1").get()).toBeNull();
  });

  it("ends after 30 idle days, also in a tab left open", () => {
    vi.useFakeTimers();
    const session = createHostedSession("agent-1");
    session.save("conv-1", "token-1");
    vi.setSystemTime(Date.now() + 29 * DAY);
    expect(createHostedSession("agent-1").get()).not.toBeNull();
    vi.setSystemTime(Date.now() + 2 * DAY);
    expect(session.get()).toBeNull();
    expect(createHostedSession("agent-1").get()).toBeNull();
    expect(device.has(KEY)).toBe(false);
  });

  it("a refused token drops the conversation; the next one can be saved", () => {
    const session = createHostedSession("agent-1");
    session.save("conv-1", "token-1");
    session.drop();
    expect(createHostedSession("agent-1").get()).toBeNull();
    session.save("conv-2", "token-2");
    expect(createHostedSession("agent-1").get()?.conversationId).toBe("conv-2");
  });

  it("starting over forgets it for good, even if a reply still streams", () => {
    const session = createHostedSession("agent-1");
    session.save("conv-1", "token-1");
    session.forget();
    session.save("conv-1", "token-2");
    expect(session.get()).toBeNull();
    expect(createHostedSession("agent-1").get()).toBeNull();
    expect(device.size).toBe(0);
  });

  it("notices when another tab forgot this conversation", () => {
    const session = createHostedSession("agent-1");
    session.save("conv-1", "token-1");
    expect(session.isForgottenBy(removed(KEY))).toBe(true);
    // The browser's site data was cleared.
    expect(session.isForgottenBy(removed(null))).toBe(true);
    expect(session.isForgottenBy(removed("other"))).toBe(false);
    // The other tab was on a conversation of its own.
    expect(session.isForgottenBy(removed(KEY, "conv-2"))).toBe(false);
    expect(
      session.isForgottenBy(
        new StorageEvent("storage", { key: KEY, newValue: "{}" }),
      ),
    ).toBe(false);
  });

  it("works for the open tab where storage is blocked", () => {
    useStorage({
      ...storage,
      setItem: () => {
        throw new Error("blocked");
      },
    });
    const session = createHostedSession("agent-1");
    session.save("conv-1", "token-1");
    expect(session.get()?.token).toBe("token-1");
  });

  it("keeps one visitor id per page", () => {
    const session = createHostedSession("agent-1");
    expect(session.visitorId()).toMatch(/^vis_[a-f0-9]{32}$/);
    expect(session.visitorId()).toBe(session.visitorId());
  });
});
