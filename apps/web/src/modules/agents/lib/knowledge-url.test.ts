import { describe, expect, it } from "vitest";

import { panelQuery } from "./knowledge-url";

describe("panelQuery", () => {
  it("opens one panel at a time and keeps the rest of the address", () => {
    expect(panelQuery("", { add: "files" })).toBe("?add=files");
    expect(panelQuery("add=files&x=1", { source: "s 1" })).toBe(
      "?x=1&source=s+1",
    );
    expect(panelQuery("source=s1&x=1", { add: "text" })).toBe("?x=1&add=text");
  });

  it("closes both without touching the rest", () => {
    expect(panelQuery("add=files&x=1", null)).toBe("?x=1");
    expect(panelQuery("source=s1", null)).toBe("");
  });
});
