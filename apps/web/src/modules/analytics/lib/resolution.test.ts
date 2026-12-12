import { describe, expect, it } from "vitest";

import { parseResolutionChannel, RESOLUTION_CHANNELS } from "./resolution";

describe("parseResolutionChannel (issue #607)", () => {
  it("keeps a known channel, the first of several", () => {
    expect(parseResolutionChannel("whatsapp")).toBe("whatsapp");
    expect(parseResolutionChannel(["widget", "email"])).toBe("widget");
  });

  it("ignores a missing, unknown or playground channel", () => {
    expect(parseResolutionChannel(undefined)).toBeNull();
    expect(parseResolutionChannel("")).toBeNull();
    expect(parseResolutionChannel("fax")).toBeNull();
    expect(parseResolutionChannel("playground")).toBeNull();
    expect(RESOLUTION_CHANNELS).not.toContain("playground");
  });
});
