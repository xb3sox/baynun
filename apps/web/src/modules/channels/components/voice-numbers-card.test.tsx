// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VoiceNumbersCard } from "./voice-numbers-card";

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

const NUMBER = {
  id: "vn-1",
  agentId: "agent-1",
  phoneNumber: "+966112345678",
  provider: "sip",
  status: "connected",
  recordCalls: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const isPatch = ([, init]: Parameters<typeof fetch>) =>
  (init?.method ?? "GET").toUpperCase() === "PATCH";

interface List {
  numbers: unknown[];
  minutes: { used: number; limit: number; remaining: number };
  providersConfigured: boolean;
}

/** Issue #526: admins connect a phone number to the agent that answers. */
describe("VoiceNumbersCard", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // jsdom has no matchMedia; the disconnect dialog asks for the breakpoint.
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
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

  const render = async (list: List) => {
    fetchMock.mockResolvedValue(Response.json(list));
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <VoiceNumbersCard
            organizationId="org-1"
            roleKnown
            canManage
            agents={[{ id: "agent-1", name: "Support" }]}
            agentsReady
            nameOf={() => "Support"}
          />
        </QueryClientProvider>,
      ),
    );
  };

  const MINUTES = { used: 12, limit: 1000, remaining: 988 };

  it("lists numbers with their agent and the month's minutes", async () => {
    await render({
      numbers: [NUMBER],
      minutes: MINUTES,
      providersConfigured: true,
    });
    await vi.waitFor(() => expect(host.textContent).toContain("+966112345678"));
    expect(host.textContent).toContain("Support");
    expect(host.textContent).toContain("channels.voice.minutes");
    expect(host.textContent).not.toContain("channels.voice.unconfiguredTitle");
    expect(host.textContent).not.toContain("channels.voice.noMinutesTitle");
    const [input] = fetchMock.mock.calls[0] ?? [];
    const url = input instanceof Request ? input.url : input?.toString();
    expect(url).toContain("/api/organizations/org-1/channels/voice/numbers");
  });

  it("turns call recording on for a number (#529)", async () => {
    await render({
      numbers: [NUMBER],
      minutes: MINUTES,
      providersConfigured: true,
    });
    const toggle = await vi.waitFor(() => {
      const found = host.querySelector<HTMLElement>('[role="switch"]');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(host.textContent).toContain("channels.voice.recordCallsHint");
    fetchMock.mockResolvedValue(
      Response.json({ number: { ...NUMBER, recordCalls: true } }),
    );
    await act(async () => toggle.click());
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(isPatch)).toBe(true),
    );
    const [url, init] = fetchMock.mock.calls.find(isPatch)!;
    const href =
      typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    expect(href).toContain("/channels/voice/numbers/vn-1");
    const body = typeof init?.body === "string" ? init.body : "";
    expect(JSON.parse(body)).toEqual({ recordCalls: true });
  });

  it("warns when calls cannot be answered", async () => {
    await render({
      numbers: [],
      minutes: { used: 0, limit: 0, remaining: 0 },
      providersConfigured: false,
    });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.voice.unconfiguredTitle"),
    );
    expect(host.textContent).toContain("channels.voice.noMinutesTitle");
    expect(host.textContent).toContain("channels.voice.empty");
  });

  it("checks the number before sending anything", async () => {
    await render({ numbers: [], minutes: MINUTES, providersConfigured: true });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.voice.empty"),
    );
    const submit = host.querySelector<HTMLButtonElement>(
      'form button[type="submit"]',
    );
    await act(async () => submit?.click());
    expect(host.textContent).toContain(
      "channels.voice.errors.phoneNumber.required",
    );
    expect(host.textContent).toContain(
      "channels.voice.errors.agentId.required",
    );
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init?.method ?? "GET").toUpperCase() === "POST",
      ),
    ).toBe(false);
  });
});
