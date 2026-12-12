import { beforeEach, describe, expect, it, vi } from "vitest";

const remote = vi.hoisted(() => ({
  connected: true,
  zidConnected: false,
  calls: [] as { orderNumber: string; phone: string }[],
  zidCalls: [] as { orderNumber: string; phone: string; language?: string }[],
  fail: false,
  recent: 0,
}));

vi.mock("@workspace/db/server", () => {
  const chain = {
    from: () => chain,
    where: async () => [{ n: remote.recent }],
  };
  return { db: { select: () => chain } };
});

vi.mock("./connection", () => ({
  isSallaConnected: async () => remote.connected,
  getSallaAccessToken: async () => "token",
}));
vi.mock("./service", () => ({
  lookupSallaOrder: async (input: { orderNumber: string; phone: string }) => {
    remote.calls.push({ orderNumber: input.orderNumber, phone: input.phone });
    if (remote.fail) throw new Error("salla down");
    return input.phone.endsWith("557777777")
      ? {
          referenceId: input.orderNumber,
          status: "Shipped",
          statusSlug: "shipped",
          createdAt: null,
          total: 230,
          currency: "SAR",
        }
      : null;
  },
}));

vi.mock("../zid/connection", () => ({
  isZidConnected: async () => remote.zidConnected,
  getZidCredentials: async () => ({
    authorization: "zid-auth",
    managerToken: "zid-manager",
    storeId: "3",
  }),
}));
vi.mock("../zid/service", () => ({
  lookupZidOrder: async (input: {
    orderNumber: string;
    phone: string;
    language?: string;
    managerToken: string;
  }) => {
    remote.zidCalls.push({
      orderNumber: input.orderNumber,
      phone: input.phone,
      language: input.language,
    });
    return input.managerToken === "zid-manager" &&
      input.phone.endsWith("557777777")
      ? {
          referenceId: input.orderNumber,
          status: "جديد",
          statusSlug: "new",
          createdAt: null,
          total: 124.15,
          currency: "SAR",
        }
      : null;
  },
}));

const { answerOrderStatus, extractOrderQuery } = await import("./order-reply");

const ask = (text: string) =>
  answerOrderStatus({
    workspaceId: "ws",
    conversationId: "conv",
    channel: "widget",
    text,
    language: "en",
  });

describe("extractOrderQuery", () => {
  it.each([
    ["where is my order 279766354", "279766354", null],
    ["order number 279766354, 0557777777", "279766354", "0557777777"],
    ["order #279766354 phone 0557777777", "279766354", "0557777777"],
    ["وين طلبي رقم ٢٧٩٧٦٦٣٥٤ جوالي +966557777777", "279766354", "0557777777"],
    ["رقم الطلب: 279766354", "279766354", null],
  ])("%s", (text, order, phone) => {
    expect(extractOrderQuery(text)).toEqual({ orderNumber: order, phone });
  });

  it("ignores messages without an order reference", () => {
    expect(extractOrderQuery("my number is 0557777777")).toBeNull();
    expect(extractOrderQuery("what are your opening hours?")).toBeNull();
    expect(extractOrderQuery("ticket #123456 colour #123456")).toBeNull();
    expect(extractOrderQuery("I want to order 10000 units")).toBeNull();
  });
});

describe("answerOrderStatus", () => {
  beforeEach(() => {
    remote.connected = true;
    remote.zidConnected = false;
    remote.fail = false;
    remote.recent = 0;
    remote.calls.length = 0;
  });

  it("answers from Salla when order and phone match", async () => {
    expect(await ask("order #279766354 0557777777")).toEqual({
      text: "Order 279766354: Shipped. Total 230 SAR.",
      lookedUp: true,
    });
  });

  it("asks for the phone before looking anything up", async () => {
    expect((await ask("my order 279766354"))?.text).toMatch(/mobile number/);
    expect(remote.calls).toEqual([]);
  });

  it("answers a phone mismatch as not found", async () => {
    expect(await ask("order no 279766354 0551111111")).toEqual({
      text: expect.stringMatching(/couldn't find/),
      lookedUp: true,
    });
  });

  it("stays out of the way without Salla or on errors", async () => {
    remote.connected = false;
    expect(await ask("order # 279766354 0557777777")).toBeNull();
    remote.connected = true;
    remote.fail = true;
    expect(await ask("order # 279766354 0557777777")).toBeNull();
    expect(await ask("hello")).toBeNull();
  });
});

describe("answerOrderStatus with Zid", () => {
  beforeEach(() => {
    remote.connected = false;
    remote.zidConnected = true;
    remote.fail = false;
    remote.recent = 0;
    remote.calls.length = 0;
    remote.zidCalls.length = 0;
  });

  it("answers from Zid when only Zid is connected", async () => {
    expect(await ask("order #60407024 0557777777")).toEqual({
      text: "Order 60407024: جديد. Total 124.15 SAR.",
      lookedUp: true,
    });
    expect(remote.calls).toEqual([]);
    expect(remote.zidCalls).toEqual([
      { orderNumber: "60407024", phone: "0557777777", language: "en" },
    ]);
  });

  it("answers a Zid phone mismatch as not found", async () => {
    expect(await ask("order #60407024 0551111111")).toEqual({
      text: expect.stringMatching(/couldn't find/),
      lookedUp: true,
    });
  });

  it("prefers Salla when both stores are connected", async () => {
    remote.connected = true;
    await ask("order #279766354 0557777777");
    expect(remote.calls).toHaveLength(1);
    expect(remote.zidCalls).toEqual([]);
  });
});

describe("answerOrderStatus limits", () => {
  beforeEach(() => {
    remote.connected = true;
    remote.zidConnected = false;
    remote.fail = false;
    remote.recent = 0;
    remote.calls.length = 0;
  });

  it("leaves handoff requests to the model", async () => {
    expect(
      await ask("order # 279766354 0557777777 is late, I want a human"),
    ).toBeNull();
  });

  it("stops calling Salla after the hourly cap, with the same reply", async () => {
    remote.recent = 5;
    expect(await ask("order # 279766354 0557777777")).toEqual({
      text: expect.stringMatching(/couldn't find/),
      lookedUp: false,
    });
    expect(remote.calls).toEqual([]);
  });
});
