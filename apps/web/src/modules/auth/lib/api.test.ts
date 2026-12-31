import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

let finishSignOut = () => {};
const signOut = vi.fn<() => Promise<{ success: boolean }>>(
  () =>
    new Promise((resolve) => {
      finishSignOut = () => resolve({ success: true });
    }),
);
const reset = vi.fn<() => void>();

vi.mock("~/lib/auth/client", () => ({ authClient: { signOut } }));
vi.mock("@workspace/analytics-web", () => ({ reset }));

describe("auth sign-out mutation", () => {
  const client = new QueryClient();
  beforeEach(() => {
    vi.clearAllMocks();
  });
  const run = async () => {
    const { auth } = await import("./api");
    return auth.mutations.signOut.mutationFn?.(undefined, {
      client,
      meta: undefined,
      mutationKey: ["auth", "signOut"],
    });
  };

  it("forgets what the account loaded, for the next one on this device", async () => {
    client.setQueryData(["inbox"], "a customer's message");
    const pending = run();
    await vi.waitFor(() => expect(signOut).toHaveBeenCalledOnce());
    expect(client.getQueryData(["inbox"])).toBeDefined();
    finishSignOut();
    await pending;
    expect(client.getQueryData(["inbox"])).toBeUndefined();
  });

  it("keeps it when signing out failed", async () => {
    client.setQueryData(["inbox"], "a customer's message");
    signOut.mockRejectedValueOnce(new Error("offline"));
    await expect(run()).rejects.toThrow("offline");
    expect(client.getQueryData(["inbox"])).toBeDefined();
  });

  it("clears the analytics identity once signed out", async () => {
    const { auth } = await import("./api");

    const mutationFn = auth.mutations.signOut.mutationFn;
    const pending = mutationFn?.(undefined, {
      client: new QueryClient(),
      meta: undefined,
      mutationKey: ["auth", "signOut"],
    });
    await Promise.resolve();

    // Still signing out: the identity must not be cleared yet.
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(reset).not.toHaveBeenCalled();

    finishSignOut();
    await pending;

    expect(reset).toHaveBeenCalledTimes(1);
  });
});
