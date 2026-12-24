import { describe, expect, it } from "vitest";

import { contactIdentifiers, mentions } from "./contact-identifiers";

const phone = (value: string) =>
  contactIdentifiers({ phones: [value], emails: [] });
const email = (value: string) =>
  contactIdentifiers({ phones: [], emails: [value] });

describe("contact identifiers in stored text (#1027)", () => {
  it.each([
    "+966512345678",
    "00966512345678",
    "966512345678",
    "0512345678",
    "+966 51 234 5678",
    "+966 (0)51-234-5678",
    "٠٥١٢٣٤٥٦٧٨",
    '{"phone":512345678}',
    '{"customer_phone": "512345678"}',
    '{"mobileNumber":"51 234 5678","a":1}',
    String.raw`{"text":"{\"phone\":\"512345678\"}"}`,
    "https://s.com/cart?phone=512345678&x=1",
    "line\\n0512345678",
    "?p=%2B966512345678&x=1",
    "?p=%20966512345678",
    "order 12 0512345678",
  ])("finds a Saudi number written as %s", (text) => {
    expect(mentions(text, phone("+966512345678"))).toBe(true);
  });

  it.each([
    "+9665123456789",
    "05123456789",
    "+966 51 234 56789",
    "+971512345678",
    "+971 512345678",
    "+971 0512345678",
    "1512345678",
    "49 512345678",
    "order 51234567",
    "512345678",
    "call me 512345678",
    "orders/512345678",
    "https://s.com/orders/512345678",
    "https://s.com/?order=512345678",
    '{"orderId":512345678}',
    '{"phoneOrderId":512345678}',
    '{"phone":"512345678 or 1"}',
    '{"phone":5123456789}',
    '{"phone":null,"orderId":512345678}',
  ])("does not take %s for it", (text) => {
    expect(mentions(text, phone("+966512345678"))).toBe(false);
  });

  it("matches another country's number only with its code", () => {
    const uae = phone("+971501234567");

    expect(mentions("+971 50 123 4567", uae)).toBe(true);
    expect(mentions("0501234567", uae)).toBe(false);
  });

  it("ignores a value too short to be a phone number", () => {
    expect(phone("1234")).toEqual([]);
    expect(phone("+123456")).toEqual([]);
  });

  it.each([
    "sara@x.com",
    "Mail SARA@X.COM.",
    "mailto:sara@x.com",
    "line\\nsara@x.com",
    "?e=sara%40x.com",
    "?e=%20sara@x.com&b",
    "بريديsara,sara@x.com",
  ])("finds an email in %s", (text) => {
    expect(mentions(text, email("Sara@x.com"))).toBe(true);
  });

  it.each(["xsara@x.com", "a.sara@x.com", "sara@x.com.sa", "sara@x.community"])(
    "does not take %s for it",
    (text) => {
      expect(mentions(text, email("sara@x.com"))).toBe(false);
    },
  );

  it("reads every character an address may have as itself", () => {
    const odd = "o'neil-a.b+c_{d}|e/f$^*?~@my-shop.com";

    expect(mentions(`to ${odd}`, email(odd))).toBe(true);
    expect(mentions(`to ${odd.replace("a.b", "axb")}`, email(odd))).toBe(false);
    expect(mentions(encodeURIComponent(odd), email(odd))).toBe(true);
  });
});
