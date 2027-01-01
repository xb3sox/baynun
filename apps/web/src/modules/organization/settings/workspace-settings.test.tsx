// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UnsavedChanges } from "~/modules/common/forms/unsaved";

import { EditTimeZone } from "./edit-time-zone";
import {
  EditTwoFactorPolicy,
  TwoFactorBlockNotice,
} from "./edit-two-factor-policy";
import { EditWeeklyReport } from "./edit-weekly-report";

import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  role: "owner",
  requireTwoFactor: false,
  readTimeZone: vi.fn<() => Promise<object>>(),
  readReport: vi.fn<() => Promise<object>>(),
}));

// Asks before leaving the page: needs the app router, which is not here.
vi.mock("~/modules/common/forms/leave-guard", () => ({
  LeaveGuard: () => null,
}));
vi.mock("./time-zone-refresh", () => ({
  refreshAfterTimeZoneChange: () => Promise.resolve(),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: React.ComponentProps<"a">) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeMember: { role: state.role },
    isMemberLoading: false,
  }),
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { twoFactorEnabled: false } } }),
    organization: {
      checkRolePermission: ({ role }: { role: string }) => role !== "member",
    },
  },
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: {
      timeZone: () => ({
        queryKey: ["time-zone"],
        queryFn: state.readTimeZone,
      }),
      twoFactorPolicy: () => ({
        queryKey: ["two-factor-policy"],
        queryFn: () => ({ requireTwoFactor: state.requireTwoFactor }),
      }),
    },
    mutations: { updateTimeZone: {}, updateTwoFactorPolicy: {} },
  },
}));
vi.mock("~/modules/overview/lib/assistant", () => ({
  ownerAssistant: {
    queries: {
      reportSettings: () => ({
        queryKey: ["report-settings"],
        queryFn: state.readReport,
      }),
    },
    mutations: { saveReportSettings: {} },
  },
}));
vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("workspace settings", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.role = "owner";
    state.requireTwoFactor = false;
    state.readTimeZone
      .mockReset()
      .mockResolvedValue({ timeZone: "Asia/Dubai" });
    state.readReport
      .mockReset()
      .mockResolvedValue({ enabled: false, locale: "ar" });
    host = document.createElement("div");
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
  });

  const render = async () => {
    await act(async () => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      root.render(
        <QueryClientProvider client={client}>
          <UnsavedChanges>
            <TwoFactorBlockNotice organizationId="org-1" />
            <EditTimeZone organizationId="org-1" />
            <EditTwoFactorPolicy organizationId="org-1" />
            <EditWeeklyReport organizationId="org-1" />
          </UnsavedChanges>
        </QueryClientProvider>,
      );
    });
    // The reads start once the page is on screen.
    await act(settle);
  };

  it("shows a failed setting with Retry instead of hiding it", async () => {
    state.readTimeZone.mockRejectedValueOnce(new Error("offline"));
    await render();
    expect(host.textContent).toContain("timeZone.edit.title");
    expect(host.textContent).toContain("settings.loadError");

    await act(async () => {
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "common:tryAgain")
        ?.click();
      await settle();
    });
    expect(host.textContent).not.toContain("settings.loadError");
    expect(host.querySelector("#organization-edit-time-zone")).not.toBeNull();
  });

  it("asks nothing about the weekly report for a member", async () => {
    state.role = "member";
    await render();
    expect(state.readReport).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("weeklyReport.edit.title");
    expect(host.textContent).toContain("timeZone.edit.missingPermission");
  });

  it("names the two-factor switch in full, and links to the owner's own setup only while it is locked", async () => {
    await render();
    const input = host.querySelector("[role=switch]");
    expect(input?.getAttribute("aria-label")).toBe(
      "twoFactorPolicy.edit.title: twoFactorPolicy.edit.label",
    );
    const setup = [...host.querySelectorAll("a")].map((a) => a.textContent);
    expect(setup).toEqual(["twoFactorPolicy.edit.enableYourselfFirst"]);

    state.role = "member";
    await render();
    expect(host.querySelector("a")).toBeNull();
    expect(host.textContent).toContain(
      "twoFactorPolicy.edit.missingPermission",
    );
  });

  it("points the time zone at every note that explains it", async () => {
    state.role = "member";
    await render();
    const field = host.querySelector("#organization-edit-time-zone");
    const notes = field?.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(
      notes.map((id) => host.querySelector(`#${id}`)?.textContent),
    ).toEqual(["timeZone.edit.description", "timeZone.edit.missingPermission"]);
  });

  it("tells a locked-out owner how to get back in, and hides what the server refuses", async () => {
    state.requireTwoFactor = true;
    state.readTimeZone.mockRejectedValue(new Error("forbidden"));
    state.readReport.mockRejectedValue(new Error("forbidden"));
    await render();
    expect(host.textContent).toContain("twoFactorPolicy.edit.blocked");
    expect(host.textContent).not.toContain("settings.loadError");
    expect(host.textContent).not.toContain("timeZone.edit.title");
    expect(host.textContent).not.toContain("weeklyReport.edit.title");
  });
});
