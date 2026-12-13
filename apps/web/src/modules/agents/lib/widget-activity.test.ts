import { describe, expect, it } from "vitest";

import { embedDomain } from "./widget-activity";

describe("embedDomain", () => {
  it("shows the host of the recorded embedding origin", () => {
    expect(embedDomain("https://shop.example.com")).toBe("shop.example.com");
    expect(embedDomain("http://127.0.0.1:8443")).toBe("127.0.0.1:8443");
  });

  it("falls back to the raw value when it is not a URL", () => {
    expect(embedDomain("not a url")).toBe("not a url");
  });
});
