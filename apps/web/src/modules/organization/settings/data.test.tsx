// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DataPrivacySettings } from "./data";

import type { Root } from "react-dom/client";

interface MemberState {
  activeMember: { role: string } | null;
  isMemberLoading: boolean;
}

const state = vi.hoisted(() => ({
  member: { activeMember: null, isMemberLoading: true } as MemberState,
  saveBlob: vi.fn<(blob: Blob, filename: string) => void>(),
  toast: vi.fn<(toast: unknown) => void>(),
}));

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("../hooks/use-active-organization", () => ({
  useActiveOrganization: () => state.member,
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: state.toast },
}));
vi.mock("~/modules/common/save-blob", () => ({ saveBlob: state.saveBlob }));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const fetchMock = vi.fn<typeof fetch>();
const PRIVACY = "/api/organizations/org-1/privacy";

type Routes = Record<string, () => Response>;

/** Answers `METHOD /path` from `routes`; anything else is a 404. */
const serve = (routes: Routes) =>
  fetchMock.mockImplementation(async (input, init) => {
    const handler = routes[`${init?.method ?? "GET"} ${pathOf(input)}`];
    return handler ? handler() : Response.json({}, { status: 404 });
  });

const pathOf = (input: RequestInfo | URL | undefined) =>
  new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : (input?.url ?? ""),
  ).pathname;

const bodyOf = (init: RequestInit | undefined): unknown =>
  typeof init?.body === "string" ? JSON.parse(init.body) : undefined;

const findButton = (label: string, scope: ParentNode) => {
  const found = [...scope.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(label),
  );
  if (!found) throw new Error(`No button "${label}"`);
  return found;
};

const retentionIs = (retentionDays: number | null): Routes => ({
  [`GET ${PRIVACY}/retention`]: () => Response.json({ retentionDays }),
});

/** Issue #76: Settings → Data & privacy. */
describe("DataPrivacySettings", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    state.saveBlob.mockReset();
    state.toast.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // Desktop: the confirmation opens as a dialog.
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: true,
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }) as unknown as MediaQueryList,
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const render = async (role: string | null, routes: Routes) => {
    state.member =
      role === null
        ? { activeMember: null, isMemberLoading: true }
        : { activeMember: { role }, isMemberLoading: false };
    serve(routes);
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <DataPrivacySettings organizationId="org-1" organizationSlug="acme" />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() =>
      expect(host.querySelector("input[type='radio']")).not.toBeNull(),
    );
  };

  const button = (label: string, scope: ParentNode = host) =>
    findButton(label, scope);
  const radio = (value: string) => {
    const found = host.querySelector<HTMLInputElement>(
      `input[type='radio'][value='${value}']`,
    );
    if (!found) throw new Error(`No radio "${value}"`);
    return found;
  };
  const calls = (method: string, path: string) =>
    fetchMock.mock.calls.filter(
      ([input, init]) =>
        (init?.method ?? "GET") === method && pathOf(input) === path,
    );

  it("shows no owner-only notice and disables nothing while the role loads", async () => {
    await render(null, retentionIs(null));

    expect(host.textContent).not.toContain("privacy.export.ownerOnly");
    expect(host.textContent).not.toContain("privacy.retention.ownerOnly");
    expect(host.querySelector("section[data-disabled]")).toBeNull();
  });

  it.each(["member", "admin"])(
    "lets a %s read the retention window but not export or change it",
    async (role) => {
      await render(role, retentionIs(180));

      expect(button("privacy.export.cta").disabled).toBe(true);
      expect(host.textContent).toContain("privacy.export.ownerOnly");
      expect(radio("180").checked).toBe(true);
      expect(radio("90").disabled).toBe(true);
      expect(host.textContent).toContain("privacy.retention.ownerOnly");
      expect(host.querySelectorAll("section[data-disabled]")).toHaveLength(2);
    },
  );

  it("downloads the export for the owner under the API's file name", async () => {
    await render("owner", {
      ...retentionIs(null),
      [`POST ${PRIVACY}/export`]: () =>
        new Response('{"format":"baynun-workspace-export-v1"}', {
          headers: {
            "content-type": "application/json",
            "content-disposition":
              'attachment; filename="baynun-export-org-1-2026-12-09.json"',
          },
        }),
    });

    await act(async () => button("privacy.export.cta").click());
    expect(calls("POST", `${PRIVACY}/export`)).toHaveLength(0);
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("privacy.export.confirmBody"),
    );
    await act(async () =>
      button("privacy.export.confirm", document.body).click(),
    );

    await vi.waitFor(() => expect(state.saveBlob).toHaveBeenCalledTimes(1));
    expect(calls("POST", `${PRIVACY}/export`)).toHaveLength(1);
    expect(state.saveBlob.mock.calls[0]?.[1]).toBe(
      "baynun-export-org-1-2026-12-09.json",
    );
    expect(host.querySelector("[role='alert']")).toBeNull();
  });

  it("says when the hourly export limit is reached", async () => {
    await render("owner", {
      ...retentionIs(null),
      [`POST ${PRIVACY}/export`]: () =>
        Response.json(
          { code: "rate_limit.exceeded", message: "Rate limit exceeded" },
          { status: 429 },
        ),
    });

    await act(async () => button("privacy.export.cta").click());
    expect(calls("POST", `${PRIVACY}/export`)).toHaveLength(0);
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("privacy.export.confirmBody"),
    );
    await act(async () =>
      button("privacy.export.confirm", document.body).click(),
    );

    await vi.waitFor(() =>
      expect(host.querySelector("[role='alert']")?.textContent).toContain(
        "privacy.errors.rateLimited",
      ),
    );
    expect(state.saveBlob).not.toHaveBeenCalled();
  });

  it("warns before a shorter window and saves it only once confirmed", async () => {
    await render("owner", {
      ...retentionIs(null),
      [`PUT ${PRIVACY}/retention`]: () => Response.json({ retentionDays: 90 }),
    });
    expect(host.textContent).not.toContain("privacy.retention.warningTitle");

    await act(async () => radio("90").click());
    expect(host.textContent).toContain("privacy.retention.warningTitle");

    await act(async () => button("privacy.retention.save").click());
    // Asked first: nothing is saved until the owner confirms.
    expect(calls("PUT", `${PRIVACY}/retention`)).toHaveLength(0);
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "privacy.retention.confirmTitle",
      ),
    );

    await act(async () =>
      button("privacy.retention.confirm", document.body).click(),
    );

    await vi.waitFor(() =>
      expect(calls("PUT", `${PRIVACY}/retention`)).toHaveLength(1),
    );
    const [, init] = calls("PUT", `${PRIVACY}/retention`)[0] ?? [];
    expect(bodyOf(init)).toEqual({ retentionDays: 90 });
    await vi.waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success" }),
      ),
    );
  });

  it("saves a longer window or turning the sweep off without asking", async () => {
    await render("owner", {
      ...retentionIs(90),
      [`PUT ${PRIVACY}/retention`]: () =>
        Response.json({ retentionDays: null }),
    });

    await act(async () => radio("off").click());
    expect(host.textContent).not.toContain("privacy.retention.warningTitle");
    await act(async () => button("privacy.retention.save").click());

    await vi.waitFor(() =>
      expect(calls("PUT", `${PRIVACY}/retention`)).toHaveLength(1),
    );
    const [, init] = calls("PUT", `${PRIVACY}/retention`)[0] ?? [];
    expect(bodyOf(init)).toEqual({ retentionDays: null });
  });

  it("shows why a retention change failed", async () => {
    await render("owner", {
      ...retentionIs(90),
      [`PUT ${PRIVACY}/retention`]: () =>
        Response.json(
          { code: "error.twoFactorRequired", message: "2FA required" },
          { status: 403 },
        ),
    });

    await act(async () => radio("365").click());
    await act(async () => button("privacy.retention.save").click());

    await vi.waitFor(() =>
      expect(host.querySelector("[role='alert']")?.textContent).toContain(
        "privacy.errors.twoFactorRequired",
      ),
    );
  });

  it("points to contact erase in the inbox and workspace erase in settings", async () => {
    await render("member", retentionIs(null));

    const hrefs = [...host.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    );
    expect(hrefs).toContain("/dashboard/acme/inbox");
    expect(hrefs).toContain("/dashboard/acme/settings");
  });
});
