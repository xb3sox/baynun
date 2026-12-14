import { describe, expect, it } from "vitest";

import {
  checkKnowledgeHealth,
  SOURCE_HEALTH_FLAG,
} from "../modules/knowledge/health";

import type {
  HealthCheckSource,
  SourceHealthFlagKind,
} from "../modules/knowledge/health";

/**
 * Knowledge health (#623, slice 1): a fixture set of sources, each with the
 * flags it should get. The checker must label at least 90% of them exactly.
 */

const PARAGRAPH_RETURNS =
  "Customers may return any unopened item within thirty days of delivery. " +
  "Refunds go back to the original payment method once the warehouse checks the item. " +
  "Opened electronics can only be exchanged for the same model when they are faulty. " +
  "Gift cards and custom orders cannot be returned under any circumstances.";

const PARAGRAPH_SHIPPING =
  "We ship to every city in Saudi Arabia, the UAE and Kuwait. " +
  "Orders placed before noon leave the warehouse on the same working day. " +
  "Couriers call the customer before delivery and accept card payment at the door. " +
  "Remote areas can take two extra days because of the courier schedule.";

const PARAGRAPH_ACCOUNT =
  "To reset your password open the sign in page and choose forgot password. " +
  "We send a link to the email on your account which stays valid for one hour. " +
  "If the email never arrives check the spam folder or contact support from the app. " +
  "Changing the email on your account needs the current password for safety.";

const PARAGRAPH_AR_RETURNS =
  "يمكن للعميل إرجاع أي منتج غير مفتوح خلال ثلاثين يوما من تاريخ الاستلام. " +
  "يعاد المبلغ إلى وسيلة الدفع الأصلية بعد فحص المنتج في المستودع. " +
  "لا يمكن استبدال الأجهزة الإلكترونية المفتوحة إلا إذا كان بها عيب مصنعي. " +
  "بطاقات الهدايا والطلبات المخصصة غير قابلة للإرجاع.";

const PARAGRAPH_AR_LOYALTY =
  "برنامج الولاء يمنح العميل نقاطا مع كل عملية شراء من المتجر أو التطبيق. " +
  "يمكن استبدال النقاط بخصم على الطلب التالي عند الدفع. " +
  "تنتهي صلاحية النقاط بعد سنة من تاريخ كسبها إذا لم تستخدم. " +
  "لا تجمع النقاط على بطاقات الهدايا أو رسوم الشحن.";

const PARAGRAPH_WARRANTY =
  "Every appliance comes with the manufacturer warranty printed on the box. " +
  "Keep the invoice because the service centre asks for it before any repair. " +
  "Damage from misuse, water or power surges is not covered by the warranty. " +
  "Our team can book the service visit for you from the order page.";

const SCANNED_PDF_JUNK =
  "%%EOF 0 0 obj << /Filter /DCTDecode >> stream ÿØÿà ��� 1 0 R 2 0 R " +
  "�� 0000000017 00000 n 0000000123 00000 n �� endstream endobj 3 0 R";

const qa = (question: string, answer: string) =>
  `Question: ${question}\nAnswer: ${answer}`;

interface Fixture extends HealthCheckSource {
  expected: SourceHealthFlagKind[];
}

const FIXTURES: Fixture[] = [
  // Healthy, distinct sources.
  text("ok-returns", [PARAGRAPH_RETURNS], []),
  text("ok-shipping", [PARAGRAPH_SHIPPING], []),
  text("ok-account", [PARAGRAPH_ACCOUNT], []),
  text("ok-ar-returns", [PARAGRAPH_AR_RETURNS], []),
  text("ok-ar-loyalty", [PARAGRAPH_AR_LOYALTY], []),
  text(
    "ok-warranty",
    [PARAGRAPH_WARRANTY, "Warranty desk phone: 920001234"],
    [],
  ),
  {
    id: "ok-qa",
    name: "ok-qa",
    type: "qa",
    chunks: [qa("Do you have gift wrapping?", "Yes, at checkout.")],
    expected: [],
  },
  {
    id: "ok-qa-2",
    name: "ok-qa-2",
    type: "qa",
    chunks: [
      qa("Can I pay in instalments?", "Yes, with Tabby or Tamara."),
      qa("Do you deliver on Fridays?", "No, only Saturday to Thursday."),
    ],
    expected: [],
  },
  text(
    "ok-url",
    [`${PARAGRAPH_SHIPPING.slice(0, 120)} Track orders on our website.`],
    [],
    "url",
  ),
  text("ok-facts", ["Branch count: 12", PARAGRAPH_WARRANTY.slice(0, 200)], []),

  // Unreadable or near-empty.
  text("empty", [""], ["unreadable"], "file"),
  text("blank-lines", ["   \n\n  \t "], ["unreadable"], "file"),
  text("page-numbers", ["1\n2\n3\n4\n5\n6"], ["unreadable"], "file"),
  text("scanned-pdf", [SCANNED_PDF_JUNK], ["unreadable"], "file"),
  text("title-only", ["Price list"], ["unreadable"], "file"),
  text("symbols", ["---- **** ==== ____ |||| ////"], ["unreadable"], "file"),
  text("no-chunks", [], ["unreadable"], "file"),
  text("ar-title-only", ["قائمة الأسعار"], ["unreadable"], "file"),

  // Near-duplicates: the same text, re-uploaded or lightly edited.
  text("dup-a", [PARAGRAPH_ACCOUNT, PARAGRAPH_WARRANTY], ["duplicate"]),
  text(
    "dup-b",
    [
      PARAGRAPH_ACCOUNT.toUpperCase(),
      PARAGRAPH_WARRANTY.replace("Our team", "The team"),
    ],
    ["duplicate"],
  ),
  text(
    "dup-ar-a",
    [PARAGRAPH_AR_LOYALTY, PARAGRAPH_AR_RETURNS],
    ["duplicate"],
    "url",
  ),
  text(
    "dup-ar-b",
    [`${PARAGRAPH_AR_LOYALTY}\n\n${PARAGRAPH_AR_RETURNS}`],
    ["duplicate"],
  ),
  text(
    "dup-c",
    [`${PARAGRAPH_SHIPPING} ${PARAGRAPH_RETURNS}`],
    ["duplicate"],
    "file",
  ),
  text(
    "dup-d",
    [PARAGRAPH_SHIPPING, PARAGRAPH_RETURNS.replace("thirty", "30")],
    ["duplicate"],
    "url",
  ),

  // Conflicts: the same fact with a different value.
  text(
    "conf-hours-a",
    ["Opening hours: 9am to 5pm", PARAGRAPH_RETURNS.slice(0, 150)],
    ["conflicting"],
  ),
  text(
    "conf-hours-b",
    ["Opening Hours - 10am to 10pm", PARAGRAPH_SHIPPING.slice(0, 150)],
    ["conflicting"],
  ),
  text(
    "conf-price-a",
    ["Delivery fee: 25 SAR", PARAGRAPH_ACCOUNT.slice(0, 150)],
    ["conflicting"],
  ),
  {
    id: "conf-price-b",
    name: "conf-price-b",
    type: "qa",
    chunks: [qa("Delivery fee?", "30 SAR")],
    expected: ["conflicting"],
  },
  text(
    "conf-ar-a",
    ["رقم خدمة العملاء: ٩٢٠٠٠١١١١", PARAGRAPH_AR_LOYALTY.slice(0, 150)],
    ["conflicting"],
  ),
  text(
    "conf-ar-b",
    ["رقم خدمة العملاء: 920002222", PARAGRAPH_AR_RETURNS.slice(0, 150)],
    ["conflicting"],
  ),
  {
    id: "conf-qa-a",
    name: "conf-qa-a",
    type: "qa",
    chunks: [qa("How many days to return an item?", "Within 14 days.")],
    expected: ["conflicting"],
  },
  {
    id: "conf-qa-b",
    name: "conf-qa-b",
    type: "qa",
    chunks: [qa("How many days to return an item?", "You have 30 days.")],
    expected: ["conflicting"],
  },
];

describe("checkKnowledgeHealth on the fixture set", () => {
  const results = checkKnowledgeHealth(FIXTURES);
  const byId = new Map(results.map((result) => [result.sourceId, result]));

  it("has at least 30 fixture sources", () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(30);
  });

  it("labels at least 90% of sources exactly", () => {
    const wrong = FIXTURES.filter((fixture) => {
      const kinds = byId.get(fixture.id)?.flags.map((flag) => flag.kind) ?? [];
      return (
        [...new Set(kinds)].sort().join() !==
        [...fixture.expected].sort().join()
      );
    }).map((fixture) => ({
      id: fixture.id,
      expected: fixture.expected,
      got: byId.get(fixture.id)?.flags.map((flag) => flag.kind),
    }));
    const correct = FIXTURES.length - wrong.length;
    // On failure, the mislabelled sources show in the diff.
    expect({ meetsTarget: correct / FIXTURES.length >= 0.9, wrong }).toEqual({
      meetsTarget: true,
      wrong: expect.any(Array),
    });
  });

  it("returns one result per source, in input order", () => {
    expect(results.map((result) => result.sourceId)).toEqual(
      FIXTURES.map((fixture) => fixture.id),
    );
  });

  it("gives every flag a plain reason and a suggested fix", () => {
    for (const result of results) {
      for (const flag of result.flags) {
        expect(flag.reason.length).toBeGreaterThan(10);
        expect(flag.fix).toBe(SOURCE_HEALTH_FLAG[flag.kind].fix);
      }
    }
  });

  it("names the other source for duplicates and conflicts", () => {
    const dup = byId.get("dup-a")?.flags.find((f) => f.kind === "duplicate");
    expect(dup?.relatedSource).toEqual({ id: "dup-b", name: "dup-b" });
    expect(dup?.reason).toContain("dup-b");

    const conflict = byId
      .get("conf-hours-a")
      ?.flags.find((f) => f.kind === "conflicting");
    expect(conflict?.relatedSource?.id).toBe("conf-hours-b");
    expect(conflict?.reason).toContain("9am to 5pm");
    expect(conflict?.reason).toContain("10am to 10pm");
  });

  it("sets status to the first flag, or healthy", () => {
    expect(byId.get("ok-returns")?.status).toBe("healthy");
    expect(byId.get("scanned-pdf")?.status).toBe("unreadable");
    expect(byId.get("conf-qa-a")?.status).toBe("conflicting");
  });
});

describe("checkKnowledgeHealth edge cases", () => {
  it("does not compare an unreadable source with others", () => {
    const results = checkKnowledgeHealth([
      text("a", [""], [], "file"),
      text("b", [""], [], "file"),
    ]);
    expect(results.map((r) => r.flags.map((f) => f.kind))).toEqual([
      ["unreadable"],
      ["unreadable"],
    ]);
  });

  it("ignores the same fact with the same value", () => {
    const results = checkKnowledgeHealth([
      text("a", ["Delivery fee: 25 SAR", PARAGRAPH_RETURNS], [], "file"),
      text("b", ["delivery fee - 25 sar", PARAGRAPH_SHIPPING], [], "file"),
    ]);
    expect(results.every((r) => r.status === "healthy")).toBe(true);
  });

  it("ignores conflicts inside a single source", () => {
    const results = checkKnowledgeHealth([
      text(
        "a",
        ["Delivery fee: 25 SAR\nDelivery fee: 30 SAR", PARAGRAPH_RETURNS],
        [],
        "file",
      ),
    ]);
    expect(results[0]?.status).toBe("healthy");
  });

  it("reads a thousands separator as part of the number", () => {
    const results = checkKnowledgeHealth([
      text("a", ["Setup fee: 1,000 SAR", PARAGRAPH_RETURNS], [], "file"),
      text("b", ["Setup fee: 1000 SAR", PARAGRAPH_SHIPPING], [], "file"),
    ]);
    expect(results.every((r) => r.status === "healthy")).toBe(true);
  });

  it("flags a source pair once, however often a label repeats", () => {
    const prices = Array.from({ length: 20_000 }, (_, i) => `Price: ${i}`);
    const results = checkKnowledgeHealth([
      text("a", [prices.join("\n")], [], "file"),
      text("b", ["Price: 99999", PARAGRAPH_SHIPPING], [], "file"),
    ]);
    expect(results.map((r) => r.flags.map((f) => f.kind))).toEqual([
      ["conflicting"],
      ["conflicting"],
    ]);
  });

  it("reads Q&A chunks in an uploaded file as questions, not labels", () => {
    const results = checkKnowledgeHealth([
      text("a", [qa("How long do returns take?", "30 days.")], [], "file"),
      text("b", [qa("How long does shipping take?", "5 days.")], [], "file"),
    ]);
    expect(results.every((r) => r.status === "healthy")).toBe(true);
  });

  it("treats the same value in another spelling as agreeing", () => {
    const results = checkKnowledgeHealth([
      text("a", ["Delivery fee: 25 SAR", PARAGRAPH_RETURNS], [], "file"),
      text("b", ["Delivery fee: 25.00 SAR", PARAGRAPH_SHIPPING], [], "file"),
      text("c", ["Delivery fee: 25,0 SAR", PARAGRAPH_ACCOUNT], [], "file"),
    ]);
    expect(results.every((r) => r.status === "healthy")).toBe(true);
  });

  it("keeps leading zeros in identifiers", () => {
    const results = checkKnowledgeHealth([
      text("a", ["Account number: 0012345678", PARAGRAPH_RETURNS], [], "file"),
      text("b", ["Account number: 12345678", PARAGRAPH_SHIPPING], [], "file"),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      "conflicting",
      "conflicting",
    ]);
  });

  it("handles no sources", () => {
    expect(checkKnowledgeHealth([])).toEqual([]);
  });
});

function text(
  id: string,
  chunks: string[],
  expected: SourceHealthFlagKind[],
  type: HealthCheckSource["type"] = "text",
): Fixture {
  return { id, name: id, type, chunks, expected };
}
