import { expect, it } from "vitest";

import ar from "./ar/dashboard.json" with { type: "json" };
import en from "./en/dashboard.json" with { type: "json" };

/** The bell shows a digit, so its spoken name has it too (WCAG 2.5.3). */
it("says the number of unread notifications as the badge shows it", () => {
  for (const { inbox } of [ar, en]) {
    const names = Object.entries(inbox.notifications).filter(
      ([key]) => key.startsWith("openUnread_") && key !== "openUnread_zero",
    );
    expect(names.length).toBeGreaterThan(1);
    for (const [, name] of names) expect(name).toContain("{{formatted}}");
  }
});
