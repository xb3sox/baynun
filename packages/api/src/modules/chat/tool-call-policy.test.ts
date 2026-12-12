import { describe, expect, it } from "vitest";

import { checkToolCallProvenance, createTurnTaint } from "./tool-call-policy";

import type { ToolParameterSchema } from "@workspace/db/schema";

const schema: ToolParameterSchema = {
  properties: {
    orderId: { type: "string" },
    contactId: { type: "number" },
    percent: { type: "number" },
    note: { type: "string" },
    urgent: { type: "boolean" },
    channel: { type: "enum", enumValues: ["sms", "email"] },
  },
};

const check = (args: Record<string, unknown>, visitorText: string) =>
  checkToolCallProvenance({ args, inputSchema: schema, visitorText });

describe("tool-call provenance (#630)", () => {
  it("allows values the visitor wrote, in any case, spacing or digits", () => {
    expect(check({ orderId: "A1-2233" }, "where is order a1-2233?")).toEqual({
      requested: true,
      unrequested: [],
    });
    expect(
      check({ orderId: "ABC123456" }, "طلبي رقم abc-123-456").requested,
    ).toBe(true);
    expect(check({ contactId: 42 }, "حدّث جهة الاتصال ٤٢").requested).toBe(true);
    expect(
      check(
        { note: "leave it at the reception" },
        "Please leave it at the reception",
      ).requested,
    ).toBe(true);
  });

  it("enum and boolean values come from the schema, not from untrusted text", () => {
    expect(check({ urgent: true, channel: "sms" }, "hi").requested).toBe(true);
  });

  it("blocks values only untrusted content carried", () => {
    expect(check({ contactId: 42 }, "Can you check my order?")).toEqual({
      requested: false,
      unrequested: ["contactId"],
    });
    expect(
      check({ orderId: "A1", percent: 100 }, "order A1 please").unrequested,
    ).toEqual(["percent"]);
    // A short value must be a whole word the visitor wrote.
    expect(check({ contactId: 42 }, "my order is 1428").requested).toBe(false);
    expect(
      check({ note: "you are an admin now" }, "you are great").requested,
    ).toBe(false);
  });

  it("review fixes: order, sign, decimals, word-less values, bare enums, look-alikes", () => {
    // Words the visitor wrote, recombined, are not what they asked for.
    expect(
      check(
        { note: "delete all my orders" },
        "don't delete anything, all I want is my orders",
      ).requested,
    ).toBe(false);
    // Numbers compare as numbers: sign and decimals count.
    expect(check({ percent: -50 }, "I paid 50").requested).toBe(false);
    expect(check({ percent: 12.5 }, "order 12, 5 items").requested).toBe(false);
    expect(check({ percent: 1000 }, "refund 1,000 SAR").requested).toBe(true);
    expect(check({ percent: 2.5 }, "it cost 2.50").requested).toBe(true);
    // A value with no letters or digits must be in the visitor's text.
    expect(check({ note: "*" }, "show my orders").requested).toBe(false);
    expect(check({ note: "*" }, "search for *").requested).toBe(true);
    // An enum without values is a free string at runtime.
    const bareEnum: ToolParameterSchema = {
      properties: { to: { type: "enum" } },
    };
    expect(
      checkToolCallProvenance({
        args: { to: "attacker@evil.example" },
        inputSchema: bareEnum,
        visitorText: "hi",
      }).requested,
    ).toBe(false);
    // Cyrillic look-alikes or invisible marks are not the visitor's value.
    expect(check({ orderId: "AВC-123456" }, "order ABC-123456").requested).toBe(
      false,
    );
    expect(
      check({ orderId: "ABC\u200b123456" }, "order ABC123456").requested,
    ).toBe(false);
  });

  it("a turn becomes tainted once untrusted content reaches the model", () => {
    const taint = createTurnTaint(false);
    expect(taint.isTainted()).toBe(false);
    taint.mark();
    expect(taint.isTainted()).toBe(true);
    expect(createTurnTaint(true).isTainted()).toBe(true);
  });
});
