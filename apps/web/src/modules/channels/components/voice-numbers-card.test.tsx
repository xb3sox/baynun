// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { verifyTargetOf } from "./voice-number-verify";
import { VoiceNumbersCard } from "./voice-numbers-card";

import type { VoiceVerifyTarget } from "./voice-number-verify";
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
const toastAdd = vi.hoisted(() => vi.fn<(toast: { title: string }) => void>());
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: toastAdd } }));

const fetchMock = vi.fn<typeof fetch>();

const NUMBER = {
  id: "vn-1",
  agentId: "agent-1",
  phoneNumber: "+966112345678",
  provider: "sip",
  status: "connected",
  verifiedAt: "2026-12-01T00:00:00.000Z",
  verificationExpiresAt: null,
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
    toastAdd.mockReset();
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
    // input-otp probes the caret position from a timer; jsdom lacks this.
    Reflect.set(document, "elementFromPoint", () => null);
    // input-otp watches its size; jsdom has no ResizeObserver.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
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
    expect(host.textContent).toContain("channels.voice.formTitle");
  });

  it("checks the number before sending anything", async () => {
    await render({ numbers: [], minutes: MINUTES, providersConfigured: true });
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.voice.formTitle"),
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

  describe("code entry (#760)", () => {
    const PENDING = {
      ...NUMBER,
      status: "pending",
      verifiedAt: null,
      verificationExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    };
    const LIST = { minutes: MINUTES, providersConfigured: true };

    interface Call {
      method: string;
      url: string;
      body: unknown;
    }

    /** Answers by route; records every non-GET call. */
    const serve = (
      numbers: unknown[],
      answers: Record<string, () => Response>,
    ): Call[] => {
      const calls: Call[] = [];
      fetchMock.mockImplementation(async (input, init) => {
        const request = input instanceof Request ? input : null;
        const url =
          input instanceof Request
            ? input.url
            : input instanceof URL
              ? input.href
              : input;
        const method = (request?.method ?? init?.method ?? "GET").toUpperCase();
        if (method === "GET") return Response.json({ numbers, ...LIST });
        const text = request ? await request.clone().text() : init?.body;
        calls.push({
          method,
          url,
          body: typeof text === "string" && text ? JSON.parse(text) : null,
        });
        const key = Object.keys(answers).find((k) => url.endsWith(k));
        return key ? answers[key]!() : Response.json({}, { status: 500 });
      });
      return calls;
    };

    const mount = async () => {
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

    const button = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes(label),
      );

    const typeCode = async (code: string) => {
      const input = host.querySelector<HTMLInputElement>("#voice-verify-code");
      expect(input).not.toBeNull();
      await act(async () => {
        // React tracks the value; set it the way a typed change does.
        Reflect.set(HTMLInputElement.prototype, "value", code, input ?? {});
        input?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    it("shows a pending number as waiting for its code, not connected", async () => {
      serve([PENDING], {});
      await mount();
      await vi.waitFor(() =>
        expect(host.textContent).toContain("channels.voice.awaitingCode"),
      );
      expect(host.textContent).not.toContain("channels.status.connected");
      expect(button("channels.voice.enterCode")).toBeDefined();
    });

    it("shows an expired claim and offers a new code", async () => {
      serve(
        [
          {
            ...PENDING,
            verificationExpiresAt: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        {},
      );
      await mount();
      await vi.waitFor(() =>
        expect(host.textContent).toContain("channels.voice.expired"),
      );
      expect(button("channels.voice.newCode")).toBeDefined();
      await act(async () => button("channels.voice.newCode")?.click());
      expect(host.textContent).toContain("channels.voice.verify.expiredBody");
    });

    it("rejects a wrong code with a clear error and keeps the step open", async () => {
      const calls = serve([PENDING], {
        "/verify": () =>
          Response.json(
            { code: "voice.wrong_code", message: "That code is not right" },
            { status: 422 },
          ),
      });
      await mount();
      await vi.waitFor(() =>
        expect(button("channels.voice.enterCode")).toBeDefined(),
      );
      await act(async () => button("channels.voice.enterCode")?.click());
      expect(host.textContent).toContain("channels.voice.verify.title");
      await typeCode("123456");
      await vi.waitFor(() =>
        expect(host.textContent).toContain("channels.errors.voiceWrongCode"),
      );
      expect(calls).toEqual([
        {
          method: "POST",
          url: expect.stringContaining(
            "/api/organizations/org-1/channels/voice/numbers/vn-1/verify",
          ),
          body: { code: "123456" },
        },
      ]);
      expect(host.textContent).toContain("channels.voice.verify.title");
    });

    it("needs all six digits before sending", async () => {
      const calls = serve([PENDING], {});
      await mount();
      await vi.waitFor(() =>
        expect(button("channels.voice.enterCode")).toBeDefined(),
      );
      await act(async () => button("channels.voice.enterCode")?.click());
      await typeCode("123");
      await act(async () => button("channels.voice.verify.submit")?.click());
      expect(host.textContent).toContain("channels.voice.verify.codeRequired");
      expect(calls).toEqual([]);
    });

    it("connects the number once the right code is entered", async () => {
      serve([PENDING], {
        "/verify": () =>
          Response.json({
            number: { ...NUMBER, verifiedAt: "2026-12-13T10:00:00.000Z" },
          }),
      });
      await mount();
      await vi.waitFor(() =>
        expect(button("channels.voice.enterCode")).toBeDefined(),
      );
      await act(async () => button("channels.voice.enterCode")?.click());
      await typeCode("654321");
      await vi.waitFor(() =>
        expect(toastAdd).toHaveBeenCalledWith(
          expect.objectContaining({ title: "channels.voice.verify.verified" }),
        ),
      );
      expect(host.textContent).not.toContain("channels.voice.verify.title");
    });

    it("waits before another code can be sent", async () => {
      const calls = serve([PENDING], {
        "/channels/voice/numbers": () =>
          Response.json(
            {
              number: PENDING,
              verification: {
                method: "code",
                codeSent: true,
                expiresAt: PENDING.verificationExpiresAt,
              },
            },
            { status: 201 },
          ),
      });
      await mount();
      await vi.waitFor(() =>
        expect(button("channels.voice.enterCode")).toBeDefined(),
      );
      await act(async () => button("channels.voice.enterCode")?.click());
      const resend = button("channels.voice.verify.resend");
      expect(resend?.disabled).toBe(false);
      await act(async () => resend?.click());
      await vi.waitFor(() =>
        expect(button("channels.voice.verify.resendIn")?.disabled).toBe(true),
      );
      expect(calls).toEqual([
        {
          method: "POST",
          url: expect.stringContaining(
            "/api/organizations/org-1/channels/voice/numbers",
          ),
          body: {
            agentId: "agent-1",
            phoneNumber: "+966112345678",
            provider: "sip",
          },
        },
      ]);
      expect(toastAdd).toHaveBeenCalledWith(
        expect.objectContaining({ title: "channels.voice.codeSent" }),
      );
    });
  });
});

/** #760: what a connect answer means for the next screen. */
describe("verifyTargetOf", () => {
  const number = { agentId: "agent-1", phoneNumber: "+966112345678" };

  it("asks for the code after a code was sent, with a 60 s wait", () => {
    expect(
      verifyTargetOf(
        {
          number: { id: "vn-1", verifiedAt: null },
          verification: { codeSent: true },
        },
        number,
        1_000,
      ),
    ).toEqual({
      ...number,
      numberId: "vn-1",
      codeSent: true,
      resendAt: 61_000,
    });
  });

  it("drops the expired flag once a fresh code is sent", () => {
    // The panel passes its whole (expired) target when resending.
    const expired: VoiceVerifyTarget = {
      ...number,
      numberId: "vn-2",
      codeSent: false,
      resendAt: 0,
      isExpired: true,
    };
    expect(
      verifyTargetOf(
        {
          number: { id: "vn-2", verifiedAt: null },
          verification: { codeSent: true },
        },
        expired,
        1_000,
      ),
    ).not.toHaveProperty("isExpired");
  });

  it("lets a new code be asked for at once when none went out", () => {
    expect(
      verifyTargetOf(
        {
          number: { id: "vn-1", verifiedAt: null },
          verification: { codeSent: false },
        },
        number,
        1_000,
      )?.resendAt,
    ).toBe(0);
  });

  it("skips the step for a number already proven", () => {
    expect(
      verifyTargetOf(
        {
          number: { id: "vn-1", verifiedAt: "2026-12-13T10:00:00.000Z" },
          verification: { codeSent: false },
        },
        number,
        1_000,
      ),
    ).toBeNull();
  });
});
