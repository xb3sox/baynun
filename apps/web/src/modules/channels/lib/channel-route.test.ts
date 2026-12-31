import { describe, expect, it } from "vitest";

import { channelFromHash, channelFromParams, CHANNELS } from "./channel-route";

const from = (query: string) => channelFromParams(new URLSearchParams(query));

describe("channelFromParams", () => {
  it("opens WhatsApp for its sheets, before any other parameter", () => {
    expect(from("connect=1")).toBe("whatsapp");
    expect(from("connection=c1&meta=select")).toBe("whatsapp");
  });

  it("opens the page a sign-in comes back to", () => {
    expect(from("meta=failed")).toBe("metaPages");
    expect(from("mailbox=connected&provider=gmail")).toBe("email");
  });

  it("takes ?channel only when it names a channel", () => {
    expect(from("channel=telegram")).toBe("telegram");
    expect(from("channel=fax")).toBeNull();
    expect(from("")).toBeNull();
  });
});

describe("channelFromHash", () => {
  it("knows the eight addresses and nothing else", () => {
    for (const key of CHANNELS) {
      expect(channelFromHash(`#channel-${key}`)).toBe(key);
    }
    expect(channelFromHash("#channels")).toBeNull();
    expect(channelFromHash("#channel-fax")).toBeNull();
    expect(channelFromHash("")).toBeNull();
  });
});
