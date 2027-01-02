import { describe, expect, it } from "vitest";

import { belongsInSetup, landing } from "./landing";

import type { LandingFacts } from "./landing";

const user = {
  isGuest: false,
  isEmailVerified: true,
  isPlatformStaff: false,
};

const facts: LandingFacts = {
  user,
  isImpersonated: false,
  workspaces: [],
  hasInvitation: false,
  onlyWorkspace: null,
};

const one = [{ slug: "rose" }];
const two = [{ slug: "rose" }, { slug: "oud" }];
const list = { redirectTo: "/dashboard" };

describe("landing", () => {
  it.each<[string, Partial<LandingFacts>, ReturnType<typeof landing>]>([
    [
      "signed out: sign in, then back here",
      { user: null },
      { redirectTo: "/auth/login?redirectTo=%2Fsetup" },
    ],
    ["a pending invitation comes first", { hasInvitation: true }, list],
    [
      "a pending invitation comes before the only workspace too",
      { hasInvitation: true, workspaces: one },
      list,
    ],
    ["support staff acting as the person", { isImpersonated: true }, list],
    [
      "platform staff with no workspace are never sent through setup",
      { user: { ...user, isPlatformStaff: true } },
      list,
    ],
    [
      "a guest account cannot own a workspace",
      { user: { ...user, isGuest: true, isEmailVerified: false } },
      { screen: "guest" },
    ],
    [
      "an unconfirmed email (the invitation list is refused then)",
      { user: { ...user, isEmailVerified: false }, hasInvitation: null },
      { screen: "verify" },
    ],
    ["no workspace and no invitation", {}, { screen: "start" }],
    [
      "one workspace without an agent",
      {
        workspaces: one,
        onlyWorkspace: { hasAgent: false, mayCreateAgent: true },
      },
      { redirectTo: "/setup/rose" },
    ],
    [
      "one workspace without an agent, for a member who may not create one",
      {
        workspaces: one,
        onlyWorkspace: { hasAgent: false, mayCreateAgent: false },
      },
      { redirectTo: "/dashboard/rose" },
    ],
    [
      "one workspace with an agent",
      {
        workspaces: one,
        onlyWorkspace: { hasAgent: true, mayCreateAgent: true },
      },
      { redirectTo: "/dashboard/rose" },
    ],
    [
      "one workspace whose agents could not be loaded",
      { workspaces: one, onlyWorkspace: null },
      { redirectTo: "/dashboard/rose" },
    ],
    ["two or more workspaces", { workspaces: two }, list],
    ["the workspace list failed", { workspaces: null }, list],
    ["the invitation list failed", { hasInvitation: null }, list],
  ])("%s", (_, given, expected) => {
    expect(landing({ ...facts, ...given })).toEqual(expected);
  });

  it("lets an unconfirmed person into the workspace they already have", () => {
    expect(
      landing({
        ...facts,
        user: { ...user, isEmailVerified: false },
        hasInvitation: null,
        workspaces: one,
        onlyWorkspace: { hasAgent: true, mayCreateAgent: true },
      }),
    ).toEqual({ redirectTo: "/dashboard/rose" });
  });
});

describe("belongsInSetup", () => {
  const cases: [string, Partial<LandingFacts>, boolean][] = [
    ["a new person", {}, true],
    [
      "a new person with an unconfirmed email",
      { user: { ...user, isEmailVerified: false }, hasInvitation: null },
      true,
    ],
    ["an invited person", { hasInvitation: true }, false],
    ["platform staff", { user: { ...user, isPlatformStaff: true } }, false],
    ["support staff acting as the person", { isImpersonated: true }, false],
    ["a guest", { user: { ...user, isGuest: true } }, false],
    [
      "the only workspace: its list can still be opened",
      {
        workspaces: one,
        onlyWorkspace: { hasAgent: false, mayCreateAgent: true },
      },
      false,
    ],
    ["a failed list", { workspaces: null }, false],
  ];

  it.each(cases)("%s", (_, given, expected) => {
    expect(belongsInSetup({ ...facts, ...given })).toBe(expected);
  });

  // `/dashboard` and `/setup` send people to each other: never in a circle.
  it.each(cases)("does not bounce %s back and forth", (_, given) => {
    const all = { ...facts, ...given };
    expect(belongsInSetup(all) && !("screen" in landing(all))).toBe(false);
  });
});
