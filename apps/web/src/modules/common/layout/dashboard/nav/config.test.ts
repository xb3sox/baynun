import { describe, expect, it } from "vitest";

import { roles } from "@workspace/auth";

import { pathsConfig } from "~/config/paths";

import {
  canAccessNav,
  canUseNav,
  getSettingsNav,
  getVisibleNav,
  NAV,
  toNavRole,
} from "./config";

import type { NavEntry } from "./config";

const ids = (entries: readonly NavEntry[]) =>
  entries.map((entry) => entry.id as string);

const paths = pathsConfig.dashboard.organization("acme");

describe("getVisibleNav", () => {
  it("shows a plain member the same top-level nav as admins", () => {
    const visible = getVisibleNav("member");
    expect(ids(visible)).toEqual([
      "home",
      "inbox",
      "customers",
      "agents",
      "analytics",
      "settings",
    ]);
  });

  it.each(["admin", "owner"] as const)("shows %s the full nav", (role) => {
    expect(ids(getVisibleNav(role))).toEqual([
      "home",
      "inbox",
      "customers",
      "agents",
      "analytics",
      "settings",
    ]);
  });

  it("keeps the primary nav at seven items or fewer", () => {
    expect(getVisibleNav("owner").length).toBeLessThanOrEqual(7);
  });

  it("groups Contacts, Leads, Appointments and Missions under Customers, and settings pages under Settings", () => {
    const owner = getVisibleNav("owner");
    expect(
      ids(owner.find((e) => e.id === "customers")?.children ?? []),
    ).toEqual(["contacts", "leads", "appointments", "missions"]);
    expect(
      ids(
        getVisibleNav("member").find((e) => e.id === "customers")?.children ??
          [],
      ),
    ).toEqual(["contacts", "leads", "appointments"]);
    expect(ids(owner.find((e) => e.id === "settings")?.children ?? [])).toEqual(
      [
        "general",
        "members",
        "channels",
        "integrations",
        "automation",
        "billing",
        "privacy",
        "audit",
      ],
    );
  });

  it("drops a group whose children are all hidden", () => {
    const entries: NavEntry[] = [
      {
        id: "customers",
        label: "customers",
        icon: "UserRound",
        minRole: "member",
        href: (p) => p.leads,
        children: [
          {
            id: "leads",
            label: "leads",
            icon: "UserRoundPlus",
            minRole: "admin",
            href: (p) => p.leads,
          },
        ],
      },
    ];
    expect(getVisibleNav("member", entries)).toEqual([]);
    expect(ids(getVisibleNav("admin", entries))).toEqual(["customers"]);
  });

  it("builds every href under the workspace", () => {
    const hrefs = getVisibleNav("owner").flatMap((entry) => [
      entry.href(paths),
      ...(entry.children ?? []).map((child) => child.href(paths)),
    ]);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href.startsWith("/dashboard/acme")).toBe(true);
    }
  });

  it("has unique ids", () => {
    const all = NAV.flatMap((entry) => [entry, ...(entry.children ?? [])]);
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
  });
});

describe("getSettingsNav", () => {
  it("hides Channels, Integrations and the audit log from plain members", () => {
    expect(ids(getSettingsNav("member"))).toEqual([
      "general",
      "members",
      "billing",
      "privacy",
    ]);
  });

  it.each(["admin", "owner"] as const)(
    "shows %s every settings section under /settings",
    (role) => {
      const sections = getSettingsNav(role);
      expect(ids(sections)).toEqual([
        "general",
        "members",
        "channels",
        "integrations",
        "automation",
        "billing",
        "privacy",
        "audit",
      ]);
      for (const section of sections) {
        expect(section.href(paths).startsWith(paths.settings.index)).toBe(true);
      }
    },
  );
});

describe("canUseNav / toNavRole", () => {
  it("orders member < admin < owner", () => {
    expect(canUseNav("member", "member")).toBe(true);
    expect(canUseNav("admin", "member")).toBe(false);
    expect(canUseNav("admin", "admin")).toBe(true);
    expect(canUseNav("admin", "owner")).toBe(true);
    expect(canUseNav("owner", "admin")).toBe(false);
  });

  it("treats unknown or missing roles as member", () => {
    expect(toNavRole(undefined)).toBe("member");
    expect(toNavRole("viewer")).toBe("member");
    expect(toNavRole("admin")).toBe("admin");
    expect(toNavRole("owner")).toBe("owner");
  });
});

describe("canAccessNav", () => {
  it("lets only admins and owners open Channels", () => {
    expect(canAccessNav("channels", "member")).toBe(false);
    expect(canAccessNav("channels", "admin")).toBe(true);
    expect(canAccessNav("channels", "owner")).toBe(true);
    expect(canAccessNav("integrations", "member")).toBe(false);
    expect(canAccessNav("integrations", "admin")).toBe(true);
    // Automation rules and macros are managed by admins (issue #479).
    expect(canAccessNav("automation", "member")).toBe(false);
    expect(canAccessNav("automation", "admin")).toBe(true);
    // Missions message customers for the workspace (issue #647).
    expect(canAccessNav("missions", "member")).toBe(false);
    expect(canAccessNav("missions", "admin")).toBe(true);
  });

  it("lets every role open the member pages, and no role open unknown ids", () => {
    expect(canAccessNav("inbox", "member")).toBe(true);
    expect(canAccessNav("billing", "member")).toBe(true);
    // Data & privacy: any member reads the retention window (issue #76).
    expect(canAccessNav("privacy", "member")).toBe(true);
    expect(canAccessNav("nope" as never, "owner")).toBe(false);
  });
});

describe("nav config against the role permissions", () => {
  it("lets every role read billing, the permission the billing page checks", () => {
    const billing = NAV.flatMap((e) => e.children ?? []).find(
      (e) => e.id === "billing",
    );
    expect(billing?.minRole).toBe("member");
    for (const role of Object.values(roles)) {
      expect(role.statements.billing).toContain("read");
    }
  });
});
