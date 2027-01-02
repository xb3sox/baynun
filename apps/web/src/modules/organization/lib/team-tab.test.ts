import { describe, expect, it } from "vitest";

import { TEAM_TABS, teamTabOf } from "./team-tab";

describe("the tab of the Team page", () => {
  it("opens the one the address names", () => {
    for (const tab of TEAM_TABS) expect(teamTabOf(tab, true)).toBe(tab);
  });

  it("opens Members for a bare or an unknown address", () => {
    expect(teamTabOf(null, true)).toBe("members");
    expect(teamTabOf("", true)).toBe("members");
    expect(teamTabOf("Teams", true)).toBe("members");
    expect(teamTabOf("billing", true)).toBe("members");
  });

  it("opens Members when the invitations are not this person's to see", () => {
    expect(teamTabOf("invitations", false)).toBe("members");
    expect(teamTabOf("teams", false)).toBe("teams");
    expect(teamTabOf("availability", false)).toBe("availability");
  });
});
