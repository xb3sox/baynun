import { describe, expect, it } from "vitest";

import { getFatooraReporter } from "../phase2";
import {
  ZatcaQrError,
  ZATCA_QR_FIELD_MAP,
  buildQrFields,
  decodeTlv,
  decodeTlvBase64,
  encodeTlv,
  validateQrFields,
  zatcaQrBase64,
} from "../tlv";

import type { ZatcaQrFields } from "../tlv";

// Ported from the old app's tests/unit/zatca.test.ts: same fixtures and
// assertions for the encoder/decoder and validation.

const VALID: ZatcaQrFields = {
  sellerName: "Baynun AI Trading Co.",
  vatNumber: "310123456700003",
  timestamp: "2026-11-28T20:00:00.000Z",
  totalWithVat: 115.0,
  vatAmount: 15.0,
};

describe("validateQrFields", () => {
  it("passes through valid fields with 2-decimal amount normalization", () => {
    const v = validateQrFields({ ...VALID, totalWithVat: 115, vatAmount: 15 });
    expect(v).toEqual({ ...VALID, totalWithVat: 115, vatAmount: 15 });
  });

  it("rejects an empty seller name", () => {
    expect(() => validateQrFields({ ...VALID, sellerName: "   " })).toThrow(
      ZatcaQrError,
    );
  });

  it("rejects VAT numbers that are not exactly 15 digits", () => {
    for (const bad of [
      "3101234567000",
      "3101234567000033",
      "31012345670000a",
      "",
    ]) {
      expect(() => validateQrFields({ ...VALID, vatNumber: bad })).toThrow(
        /15 digits/,
      );
    }
  });

  it("rejects unparseable timestamps", () => {
    for (const bad of ["", "not-a-date", "2026-13-45"]) {
      expect(() => validateQrFields({ ...VALID, timestamp: bad })).toThrow(
        /ISO-8601/,
      );
    }
  });

  it("rejects negative / non-finite / oversized amounts", () => {
    expect(() => validateQrFields({ ...VALID, vatAmount: -1 })).toThrow(
      /non-negative/,
    );
    expect(() =>
      validateQrFields({ ...VALID, totalWithVat: Number.NaN }),
    ).toThrow(/non-negative/);
    expect(() =>
      validateQrFields({ ...VALID, totalWithVat: Number.POSITIVE_INFINITY }),
    ).toThrow(/non-negative/);
    expect(() =>
      validateQrFields({ ...VALID, totalWithVat: 99_999_999 }),
    ).toThrow(/ceiling/);
  });

  it("enforces the 255-byte TLV cap on long values", () => {
    expect(() =>
      validateQrFields({ ...VALID, sellerName: "x".repeat(256) }),
    ).toThrow(/255-byte value cap/);
    expect(() =>
      validateQrFields({ ...VALID, sellerName: "x".repeat(255) }),
    ).not.toThrow();
  });
});

describe("encodeTlv / decodeTlv", () => {
  it("produces the 5-tag spec order with single-byte tag+length framing", () => {
    const bytes = encodeTlv(VALID);
    expect(bytes[0]).toBe(1);
    expect(bytes[1]).toBe(new TextEncoder().encode(VALID.sellerName).length);
    const pairs = decodeTlv(bytes);
    expect(pairs.map((p) => p.tag)).toEqual([1, 2, 3, 4, 5]);
  });

  it("round-trips every value", () => {
    const pairs = decodeTlv(encodeTlv(VALID));
    expect(pairs).toEqual([
      { tag: 1, value: VALID.sellerName },
      { tag: 2, value: VALID.vatNumber },
      { tag: 3, value: VALID.timestamp },
      { tag: 4, value: "115.00" },
      { tag: 5, value: "15.00" },
    ]);
  });

  it("formats amounts with exactly 2 decimals", () => {
    const pairs = decodeTlv(
      encodeTlv({ ...VALID, totalWithVat: 49.5, vatAmount: 6.4 }),
    );
    expect(pairs[3]!.value).toBe("49.50");
    expect(pairs[4]!.value).toBe("6.40");
  });

  it("handles Arabic (multi-byte UTF-8) seller names by byte length", () => {
    const fields: ZatcaQrFields = {
      ...VALID,
      sellerName: "شركة بينون للذكاء الاصطناعي",
    };
    const bytes = encodeTlv(fields);
    const byteLen = new TextEncoder().encode(fields.sellerName).length;
    expect(byteLen).toBeGreaterThan(fields.sellerName.length); // multi-byte
    expect(bytes[1]).toBe(byteLen);
    expect(decodeTlv(bytes)[0]).toEqual({ tag: 1, value: fields.sellerName });
  });

  it("rejects truncated payloads (dangling length / short value)", () => {
    const bytes = encodeTlv(VALID);
    expect(() => decodeTlv(bytes.subarray(0, 1))).toThrow(/truncated/);
    expect(() => decodeTlv(bytes.subarray(0, bytes.length - 3))).toThrow(
      /truncated/,
    );
  });

  it("base64 wrapper round-trips through decodeTlvBase64", () => {
    const b64 = zatcaQrBase64(VALID);
    expect(Buffer.from(b64, "base64")).toEqual(Buffer.from(encodeTlv(VALID)));
    expect(decodeTlvBase64(b64)[0]!.value).toBe(VALID.sellerName);
  });

  it("matches ZATCA's published QR example byte for byte", () => {
    // "Guide to Developed FATOORA Compliant QR Code" (18 Nov 2021), p. 6-7.
    expect(
      zatcaQrBase64({
        sellerName: "Bobs Records",
        vatNumber: "310122393500003",
        timestamp: "2022-04-25T15:30:00Z",
        totalWithVat: 1000,
        vatAmount: 150,
      }),
    ).toBe(
      "AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==",
    );
  });
});

describe("ZATCA_QR_FIELD_MAP + buildQrFields", () => {
  it("maps all 5 tags to documented sources", () => {
    expect(Object.values(ZATCA_QR_FIELD_MAP).map((m) => m.tag)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    for (const m of Object.values(ZATCA_QR_FIELD_MAP)) {
      expect(m.source.length).toBeGreaterThan(10);
    }
  });

  it("fails closed on an unset seller identity", () => {
    // An unconfigured seller must throw rather than emit a QR payload with
    // an empty seller.
    expect(() =>
      buildQrFields(
        { name: "", vatNumber: "" },
        { timestamp: Date.now(), totalWithVat: 115, vatAmount: 15 },
      ),
    ).toThrow(ZatcaQrError);
  });
});

describe("phase 2 (Fatoora) seam", () => {
  it("is not configured: no reporter exists", () => {
    expect(getFatooraReporter()).toBeNull();
  });
});
