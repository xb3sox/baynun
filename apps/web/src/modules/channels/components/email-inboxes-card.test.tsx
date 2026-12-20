// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EmailInboxesCard } from "./email-inboxes-card";

import type { Root } from "react-dom/client";

// The API client reads the app env at import; CI sets no NEXT_PUBLIC_* values.
// In jsdom the client uses window.location.origin, so no env value is needed.
vi.mock("../../../../env.client", () => ({ default: {} }));
// The real auth client leaves a session timer that fires after jsdom is torn
// down ("window is not defined"), which fails the run as an unhandled error.
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { emailVerified: true } } }),
  },
}));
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

const INBOX = {
  id: "inbox-1",
  agentId: "agent-1",
  address: "help@shop.example.com",
  replyMode: "draft",
  status: "connected",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

/** Issue #459: only the deployment's inbound provider can deliver email. */
describe("EmailInboxesCard inbound email state", () => {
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

  const render = async (list: {
    inboxes: unknown[];
    inboundConfigured: boolean;
  }) => {
    fetchMock.mockResolvedValue(Response.json(list));
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <EmailInboxesCard
            organizationId="org-1"
            publicUrl="https://app.baynun.test"
            roleKnown
            canManage
            agents={[{ id: "agent-1", name: "Support" }]}
            agentsReady
            nameOf={() => "Support"}
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() =>
      expect(host.textContent).not.toContain("channels.email.loadError"),
    );
  };

  it("warns admins when the deployment cannot receive inbound email", async () => {
    await render({ inboxes: [INBOX], inboundConfigured: false });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.email.unconfiguredTitle"),
    );
    expect(host.textContent).toContain("channels.email.unconfiguredBody");
  });

  it("shows no warning when inbound email is set up, and says who can deliver", async () => {
    await render({ inboxes: [INBOX], inboundConfigured: true });
    await vi.waitFor(() => expect(host.textContent).toContain(INBOX.address));
    expect(host.textContent).not.toContain("channels.email.unconfiguredTitle");
    expect(host.textContent).toContain("channels.email.routingHint");
  });
});
