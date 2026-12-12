import { describe, expect, it } from "vitest";

import { activeSection } from "./settings-nav";

const sections = [
  { id: "workspace", label: "Workspace", href: "/en/dashboard/acme/settings" },
  { id: "team", label: "Team", href: "/en/dashboard/acme/settings/team" },
  {
    id: "billing",
    label: "Billing",
    href: "/en/dashboard/acme/settings/billing",
  },
];

describe("activeSection", () => {
  it("picks the section whose href is the longest prefix of the path", () => {
    expect(
      activeSection(sections, "/en/dashboard/acme/settings/team")?.id,
    ).toBe("team");
    expect(activeSection(sections, "/en/dashboard/acme/settings")?.id).toBe(
      "workspace",
    );
  });

  it("keeps a section selected on its sub-pages", () => {
    expect(
      activeSection(sections, "/en/dashboard/acme/settings/billing/invoices/1")
        ?.id,
    ).toBe("billing");
  });

  it("does not match a sibling that only shares a prefix", () => {
    expect(
      activeSection(sections, "/en/dashboard/acme/settings/teams-old")?.id,
    ).toBe("workspace");
  });
});
