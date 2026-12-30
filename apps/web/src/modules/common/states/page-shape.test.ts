import { describe, expect, it } from "vitest";

import { pageShape } from "./page-shape";

describe("pageShape", () => {
  it.each([
    ["/en/dashboard", "workspaces"],
    ["/ar/dashboard/settings", "settingsPage"],
    ["/ar/dashboard/settings/security", "settingsPage"],
    ["/en/dashboard/acme", "home"],
    ["/en/dashboard/acme/", "home"],
    ["/en/dashboard/acme/inbox", "inbox"],
    ["/en/dashboard/acme/inbox/conv_1", "inbox"],
    ["/en/dashboard/acme/contacts", "contacts"],
    ["/en/dashboard/acme/contacts/c_1", "record"],
    ["/en/dashboard/acme/leads", "leads"],
    ["/en/dashboard/acme/agents", "agents"],
    ["/en/dashboard/acme/agents/new", "form"],
    ["/en/dashboard/acme/agents/a_1", "agent"],
    ["/en/dashboard/acme/agents/a_1/knowledge/unanswered", "agent"],
    ["/en/dashboard/acme/analytics", "analytics"],
    ["/en/dashboard/acme/analytics/team", "teamPerformance"],
    ["/en/dashboard/acme/settings/team", "settingsPage"],
    ["/en/dashboard/acme/unknown", "home"],
    ["/en/admin", "list"],
    ["/en/admin/users/u_1", "list"],
    // A workspace may be called "admin".
    ["/en/dashboard/admin", "home"],
    [null, "home"],
  ])("%s loads as %s", (pathname, shape) => {
    expect(pageShape(pathname)).toBe(shape);
  });
});
