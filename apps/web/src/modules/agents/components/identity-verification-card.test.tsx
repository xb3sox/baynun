// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IdentityVerificationCard } from "./identity-verification-card";

import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));

const fetchMock = vi.fn<typeof fetch>();
const SECRET = "s3cret-value-for-tests-0123456789abcdef";
const ROTATED = "rotated-value-for-tests-0123456789abcdef";

const settle = async (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => undefined);
    check();
  });

const urlOf = (call: Parameters<typeof fetch> | undefined) => {
  const input = call?.[0];
  return input instanceof Request ? input.url : String(input);
};

describe("identity verification card (#514)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (canManage: boolean) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <IdentityVerificationCard orgId="org-1" canManage={canManage} />
        </QueryClientProvider>,
      ),
    );
  };

  const button = (key: string) => {
    const found = [...host.querySelectorAll("button")].find((item) =>
      item.textContent?.includes(key),
    );
    if (!found) throw new Error(`No button ${key}`);
    return found;
  };

  it("does not load the secret until an admin asks to see it", async () => {
    fetchMock.mockResolvedValue(Response.json({ secret: SECRET }));
    await render(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain(SECRET);
    // The signing guide never carries the secret itself.
    expect(host.textContent).toContain("createHmac");

    await act(async () => button("agents.identity.reveal").click());
    await settle(() => expect(host.textContent).toContain(SECRET));
    expect(urlOf(fetchMock.mock.calls[0])).toContain(
      "/api/organizations/org-1/widget-identity",
    );
  });

  it("rotates only after a confirm, then shows the new secret", async () => {
    // Like the API: the stored secret is whatever the last rotation made.
    let stored = SECRET;
    fetchMock.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method =
        input instanceof Request ? input.method : (init?.method ?? "GET");
      if (url.endsWith("/rotate") && method === "POST") stored = ROTATED;
      return Response.json({ secret: stored });
    });
    await render(true);
    await act(async () => button("agents.identity.rotate").click());
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => button("agents.identity.rotateConfirm").click());
    await settle(() => expect(host.textContent).toContain(ROTATED));
    expect(urlOf(fetchMock.mock.calls[0])).toContain(
      "/api/organizations/org-1/widget-identity/rotate",
    );
  });

  it("refetches on each reveal, so another admin's rotation shows", async () => {
    let stored = SECRET;
    fetchMock.mockImplementation(async () => Response.json({ secret: stored }));
    await render(true);
    await act(async () => button("agents.identity.reveal").click());
    await settle(() => expect(host.textContent).toContain(SECRET));

    stored = ROTATED; // rotated elsewhere
    await act(async () => button("agents.identity.hide").click());
    await act(async () => button("agents.identity.reveal").click());
    await settle(() => expect(host.textContent).toContain(ROTATED));
  });

  it("a read still pending at a rotation cannot bring the old secret back", async () => {
    const pendingReads: (() => void)[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const method =
        input instanceof Request ? input.method : (init?.method ?? "GET");
      if (url.endsWith("/rotate") && method === "POST") {
        return Response.json({ secret: ROTATED });
      }
      // The read answers only after the rotation, with the old secret.
      await new Promise<void>((resolve) => {
        pendingReads.push(resolve);
      });
      return Response.json({ secret: SECRET });
    });
    await render(true);
    await act(async () => button("agents.identity.reveal").click());
    await act(async () => button("agents.identity.rotate").click());
    await act(async () => button("agents.identity.rotateConfirm").click());
    await settle(() => expect(host.textContent).toContain(ROTATED));

    expect(pendingReads.length).toBeGreaterThan(0);
    await act(async () => {
      for (const release of pendingReads) release();
    });
    // Let the late read land, if it is going to.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(host.textContent).toContain(ROTATED);
    expect(host.textContent).not.toContain(SECRET);
  });

  it("tells members it is for admins and loads nothing", async () => {
    await render(false);
    expect(host.textContent).toContain("agents.identity.restricted");
    expect(host.querySelectorAll("button")).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
