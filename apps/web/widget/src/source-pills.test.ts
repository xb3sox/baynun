// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { sourcePills } from "./sources";

/** Issue #293: cited sources are pills, as on the hosted chat page. */
const mark = () => document.createElement("i");

describe("sourcePills", () => {
  it("renders one pill per source, linking only published ones", () => {
    const el = sourcePills(
      [
        { name: "قائمة الأسعار", url: null },
        { name: "Returns", url: "https://app.example/ar/help/acme/returns" },
      ],
      "المصادر",
      mark,
    );
    expect(el.className).toBe("src");
    expect(el.querySelector(".sr")?.textContent).toBe("المصادر: ");
    // Label, then the names with a separator: read as one sentence.
    expect(el.textContent).toBe("المصادر: قائمة الأسعار, Returns");
    const pills = el.querySelectorAll(".sc");
    expect(pills).toHaveLength(2);
    expect(pills[0]?.tagName).toBe("SPAN");
    expect(pills[0]?.querySelector("bdi")?.textContent).toBe("قائمة الأسعار");
    const link = pills[1] as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe(
      "https://app.example/ar/help/acme/returns",
    );
    expect(link.rel).toBe("noopener noreferrer");
    expect(link.target).toBe("_blank");
    expect(link.querySelector("i")).not.toBeNull();
  });
});
