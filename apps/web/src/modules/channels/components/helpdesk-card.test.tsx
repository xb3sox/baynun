// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HelpdeskCard } from "./helpdesk-card";

import type { Root } from "react-dom/client";

// The API client reads the app env at import; CI sets no NEXT_PUBLIC_* values.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const READY = {
  provider: "zendesk",
  accountId: "acme",
  email: "agent@acme.example",
  enabled: true,
  credentialsReadable: true,
  hasWebhookSecret: true,
  webhookPath: "/api/channels/helpdesk/webhook/abc",
};
const WEBHOOK = "https://app.example/api/channels/helpdesk/webhook/abc";

describe("HelpdeskCard", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("scrollTo", () => undefined);
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (connection: Partial<typeof READY>) => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ connection: { ...READY, ...connection } }),
    );
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <HelpdeskCard
            organizationId="org-1"
            publicUrl="https://app.example"
            roleKnown
            canManage
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain("agent@acme.example"),
    );
  };
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === text);

  it("offers new credentials, and nothing else, when the saved ones cannot be read", async () => {
    await render({ credentialsReadable: false, hasWebhookSecret: false });
    expect(host.textContent).toContain("channels.row.attention");
    expect(host.textContent).not.toContain("setupUnfinished");
    expect(host.textContent).not.toContain(WEBHOOK);
    expect(button("channels.helpdesk.addSecret")).toBeUndefined();
    const update = button("channels.helpdesk.update");
    expect(update?.closest('[role="alert"]')).not.toBeNull();
    await act(async () => update?.click());
    expect(document.getElementById("helpdesk-apiToken")).not.toBeNull();
  });

  it("puts the address in the step that needs it, until the secret is added", async () => {
    await render({ hasWebhookSecret: false });
    expect(host.textContent).toContain("channels.helpdesk.setupUnfinished");
    const [first, ...later] = host.querySelectorAll("ol > li");
    expect(first?.textContent).toContain(WEBHOOK);
    for (const step of later) expect(step.textContent).not.toContain(WEBHOOK);
    expect(button("channels.helpdesk.addSecret")).toBeDefined();
  });

  it("is connected once everything is in place", async () => {
    await render({});
    expect(host.textContent).toContain("channels.status.connected");
    expect(host.textContent).not.toContain("setupUnfinished");
    expect(button("channels.helpdesk.addSecret")).toBeUndefined();
  });
});
