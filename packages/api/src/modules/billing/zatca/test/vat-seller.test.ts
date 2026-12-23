import { describe, expect, it } from "vitest";

import { addVat, config } from "@workspace/billing";

import { formatInvoiceNumber, qrTimestamp } from "../invoice";
import { DEFAULT_INVOICE_PREFIX, sellerProfileFrom } from "../seller";
import {
  formatHalalas,
  splitVatInclusive,
  STANDARD_VAT_RATE_BASIS_POINTS,
} from "../vat";

describe("splitVatInclusive (the charged amount includes 15% VAT)", () => {
  it("uses the 15% standard rate", () => {
    expect(STANDARD_VAT_RATE_BASIS_POINTS).toBe(1500);
  });

  it("invoices every catalog price as its net once checkout adds VAT", () => {
    const paid = config.plans.flatMap((plan) =>
      plan.variants.flatMap((v) =>
        !v.custom && "cost" in v && v.cost > 0 ? [v.cost] : [],
      ),
    );
    expect(paid.length).toBeGreaterThan(0);
    for (const cost of paid) {
      expect(splitVatInclusive(addVat(cost)).net).toBe(cost);
    }
  });

  it("splits exact amounts", () => {
    expect(splitVatInclusive(11_500)).toEqual({
      net: 10_000,
      vat: 1_500,
      total: 11_500,
    });
    expect(splitVatInclusive(115)).toEqual({ net: 100, vat: 15, total: 115 });
  });

  it("rounds the net to the nearest halala on tiny amounts", () => {
    expect(splitVatInclusive(0)).toEqual({ net: 0, vat: 0, total: 0 });
    // 1 / 1.15 = 0.87 -> 1 net, 0 VAT.
    expect(splitVatInclusive(1)).toEqual({ net: 1, vat: 0, total: 1 });
    // 7 / 1.15 = 6.087 -> 6 net, 1 VAT.
    expect(splitVatInclusive(7)).toEqual({ net: 6, vat: 1, total: 7 });
    // 8 / 1.15 = 6.957 -> 7 net, 1 VAT.
    expect(splitVatInclusive(8)).toEqual({ net: 7, vat: 1, total: 8 });
  });

  it("rounds amounts not divisible by 1.15", () => {
    // 99.00 SAR: 9900 / 1.15 = 8608.695... -> 8609 net, 1291 VAT.
    expect(splitVatInclusive(9_900)).toEqual({
      net: 8_609,
      vat: 1_291,
      total: 9_900,
    });
    // 199.00 SAR: 19900 / 1.15 = 17304.347... -> 17304 net, 2596 VAT.
    expect(splitVatInclusive(19_900)).toEqual({
      net: 17_304,
      vat: 2_596,
      total: 19_900,
    });
  });

  it("is exact for large amounts", () => {
    // 9,999,999.99 SAR (the QR ceiling).
    const big = splitVatInclusive(999_999_999);
    expect(big.net).toBe(869_565_217); // 869565216.52 -> ...217
    expect(big.net + big.vat).toBe(999_999_999);
    const huge = splitVatInclusive(Number.MAX_SAFE_INTEGER);
    expect(huge.net + huge.vat).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("always has subtotal + VAT = total and VAT close to 15% of net", () => {
    for (let total = 0; total <= 20_000; total += 1) {
      const { net, vat } = splitVatInclusive(total);
      expect(net + vat).toBe(total);
      expect(Math.abs(net * 0.15 - vat)).toBeLessThanOrEqual(0.58);
      // net is the nearest integer to total / 1.15.
      expect(Math.abs(net - total / 1.15)).toBeLessThanOrEqual(0.5);
    }
  });

  it("rejects non-integer or negative totals", () => {
    expect(() => splitVatInclusive(1.5)).toThrow(RangeError);
    expect(() => splitVatInclusive(-1)).toThrow(RangeError);
  });

  it("formats halalas without float math", () => {
    expect(formatHalalas(0)).toBe("0.00");
    expect(formatHalalas(1)).toBe("0.01");
    expect(formatHalalas(9_900)).toBe("99.00");
    expect(formatHalalas(123_456)).toBe("1234.56");
  });
});

describe("invoice number and QR timestamp", () => {
  it("pads the sequence under the prefix", () => {
    expect(formatInvoiceNumber("INV", 1)).toBe("INV-000001");
    expect(formatInvoiceNumber("WSL", 1_234_567)).toBe("WSL-1234567");
  });

  it("uses whole-second UTC ISO-8601 with Z", () => {
    expect(qrTimestamp(new Date("2026-11-30T09:08:07.654Z"))).toBe(
      "2026-11-30T09:08:07Z",
    );
  });
});

describe("sellerProfileFrom", () => {
  const complete = {
    ZATCA_SELLER_NAME_AR: "شركة بينون للتقنية",
    ZATCA_SELLER_VAT_NUMBER: "310123456700003",
    ZATCA_SELLER_ADDRESS_LINE_1: "8228 طريق الملك فهد، حي العليا",
    ZATCA_SELLER_CITY: "الرياض",
    ZATCA_SELLER_POSTAL_CODE: "12214",
  };

  it("is disabled with nothing configured, naming what is missing", () => {
    const status = sellerProfileFrom({});
    expect(status.enabled).toBe(false);
    if (status.enabled) return;
    expect(status.problems).toEqual([
      "ZATCA_SELLER_NAME_AR",
      "ZATCA_SELLER_VAT_NUMBER",
      "ZATCA_SELLER_ADDRESS_LINE_1",
      "ZATCA_SELLER_CITY",
      "ZATCA_SELLER_POSTAL_CODE",
    ]);
  });

  it("is enabled with the required fields and applies defaults", () => {
    const status = sellerProfileFrom(complete);
    expect(status).toEqual({
      enabled: true,
      profile: {
        legalNameAr: complete.ZATCA_SELLER_NAME_AR,
        legalNameEn: null,
        vatNumber: complete.ZATCA_SELLER_VAT_NUMBER,
        crNumber: null,
        addressLines: [complete.ZATCA_SELLER_ADDRESS_LINE_1, "الرياض 12214"],
        invoicePrefix: DEFAULT_INVOICE_PREFIX,
      },
    });
  });

  it("rejects each invalid field by name, never leaking the value", () => {
    const cases: [Record<string, string>, string][] = [
      [{ ZATCA_SELLER_NAME_AR: "Baynun Ltd" }, "ZATCA_SELLER_NAME_AR"],
      [
        { ZATCA_SELLER_VAT_NUMBER: "31012345670000" },
        "ZATCA_SELLER_VAT_NUMBER",
      ],
      [
        { ZATCA_SELLER_VAT_NUMBER: "3101234567000x3" },
        "ZATCA_SELLER_VAT_NUMBER",
      ],
      [{ ZATCA_SELLER_POSTAL_CODE: "1221" }, "ZATCA_SELLER_POSTAL_CODE"],
      [{ ZATCA_SELLER_CR_NUMBER: "12345" }, "ZATCA_SELLER_CR_NUMBER"],
      [{ ZATCA_INVOICE_PREFIX: "bad prefix!" }, "ZATCA_INVOICE_PREFIX"],
      [{ ZATCA_SELLER_CITY: "   " }, "ZATCA_SELLER_CITY"],
      // Arabic-Indic digits are not Arabic text.
      [{ ZATCA_SELLER_NAME_AR: "١٢٣٤٥" }, "ZATCA_SELLER_NAME_AR"],
      // Tatweel and vowel marks alone are not Arabic text either.
      [{ ZATCA_SELLER_NAME_AR: "ــ" }, "ZATCA_SELLER_NAME_AR"],
      [{ ZATCA_SELLER_NAME_AR: "Co َٰ" }, "ZATCA_SELLER_NAME_AR"],
      [{ ZATCA_SELLER_CITY: "ـ" }, "ZATCA_SELLER_CITY"],
      [
        { ZATCA_SELLER_ADDRESS_LINE_1: "8228 King Fahd Rd" },
        "ZATCA_SELLER_ADDRESS_LINE_1",
      ],
      [{ ZATCA_SELLER_CITY: "Riyadh" }, "ZATCA_SELLER_CITY"],
      // 128 Arabic letters = 256 UTF-8 bytes: over the QR value cap.
      [{ ZATCA_SELLER_NAME_AR: "ش".repeat(128) }, "ZATCA_SELLER_NAME_AR"],
    ];
    for (const [patch, name] of cases) {
      const status = sellerProfileFrom({ ...complete, ...patch });
      expect(status).toEqual({ enabled: false, problems: [name] });
    }
  });

  it("accepts an Arabic name at exactly the 255-byte QR cap", () => {
    // 127 Arabic letters (254 bytes) + one ASCII letter (1 byte).
    const name = `${"ش".repeat(127)}x`;
    expect(new TextEncoder().encode(name).length).toBe(255);
    expect(
      sellerProfileFrom({ ...complete, ZATCA_SELLER_NAME_AR: name }).enabled,
    ).toBe(true);
  });

  it("keeps optional fields when valid", () => {
    const status = sellerProfileFrom({
      ...complete,
      ZATCA_SELLER_NAME_EN: "Baynun Technology Co.",
      ZATCA_SELLER_CR_NUMBER: "1010123456",
      ZATCA_SELLER_ADDRESS_LINE_2: "مبنى 3",
      ZATCA_INVOICE_PREFIX: "wsl",
    });
    expect(status.enabled && status.profile).toMatchObject({
      legalNameEn: "Baynun Technology Co.",
      crNumber: "1010123456",
      addressLines: [
        complete.ZATCA_SELLER_ADDRESS_LINE_1,
        "مبنى 3",
        "الرياض 12214",
      ],
      invoicePrefix: "WSL",
    });
  });
});
