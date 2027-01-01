import { describe, expect, it } from "vitest";

import { setupAddress } from "./address";

describe("setupAddress", () => {
  it("keeps the step, agent, language and website, and nothing else", () => {
    expect(
      setupAddress("acme", {
        step: "live",
        agent: "a1",
        lang: "ar",
        site: "https://acme.sa/?a=1&b=2",
        other: "x",
      }),
    ).toBe(
      "/setup/acme?step=live&agent=a1&lang=ar&site=https%3A%2F%2Facme.sa%2F%3Fa%3D1%26b%3D2",
    );
  });

  it("drops a value given twice, and the question mark when nothing is left", () => {
    expect(setupAddress("acme", { step: ["live", "preview"] })).toBe(
      "/setup/acme",
    );
  });
});
