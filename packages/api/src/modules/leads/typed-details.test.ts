import { describe, expect, it } from "vitest";

import { typedContactDetails } from "./typed-details";

const phoneIn = (text: string) => typedContactDetails(text).phone;
const emailIn = (text: string) => typedContactDetails(text).email;

describe("a phone typed in a chat", () => {
  it.each([
    ["0501234567", "+966501234567"],
    ["جوالي ٠٥٠ ١٢٣ ٤٥٦٧ شكرا", "+966501234567"],
    ["رقمي: 050-123-4567.", "+966501234567"],
    ["رقم جوالي 0501234567", "+966501234567"],
    ["۰۵۰۱۲۳۴۵۶۷", "+966501234567"],
    ["call +966 (50) 123 4567 please", "+966501234567"],
    ["966501234567", "+966501234567"],
    ["00966501234567", "+966501234567"],
    ["\u202a+966 50 123 4567\u202c", "+966501234567"],
    ["+966 0501234567", "+966501234567"],
    ["office 011 234 5678", "+966112345678"],
    ["+971 50 123 4567", "+971501234567"],
    ["00971501234567", "+971501234567"],
    ["+44 20 7946 0958", "+442079460958"],
    ["order 12345, my number is 0501234567", "+966501234567"],
    ["طلبي رقم 12345 وجوالي 0501234567", "+966501234567"],
    ["0501234567 or 050 123 4567", "+966501234567"],
  ])("%s", (text, phone) => {
    expect(phoneIn(text)).toBe(phone);
  });

  it.each([
    "My order number is 0512345678",
    "order #0512345678",
    "invoice no. 0512345678",
    "رقم الطلب 0512345678",
    "رقم طلبي هو ٠٥١٢٣٤٥٦٧٨",
    "طلبي رقم 0512345678",
    "فاتورة 0512345678",
    "رقم الشحنة: 0512345678",
    "#0512345678",
    "INV0512345678",
    "https://shop.example/track/0512345678",
    // Without a leading 0, + or country code it can be any number.
    "512345678",
    "5123456789",
    "1012345678",
    "0012345678",
    "1,250 SAR",
    "السعر 501234567 ريال",
    "+50000000 SAR",
    "05-12-2027 10",
    "01/12/2027 1000",
    "2027-01-02 10:00",
    "050123456",
    "05012345678",
    "+966 12",
    "0501234567 or 0559876543",
    "0501234567 and +971501234567",
    // Where the number ends is a guess: a time or a count follows it.
    "+971501234567 10 pm",
    "+971 50 123 4567 3 pieces",
    "+1 415 555 0123 10",
    // Groups of a longer number.
    "SA03 8000 0012 3456 7891 2345",
    "",
  ])("is not in: %s", (text) => {
    expect(phoneIn(text)).toBeUndefined();
  });
});

describe("an email typed in a chat", () => {
  it.each([
    ["Sara@Example.com", "sara@example.com"],
    ["it is sara.k+shop@mail.example.sa.", "sara.k+shop@mail.example.sa"],
    ["بريدي sara@example.com وشكرا", "sara@example.com"],
    ["sara@example.com (SARA@example.com)", "sara@example.com"],
  ])("%s", (text, email) => {
    expect(emailIn(text)).toBe(email);
  });

  it.each(["sara@", "@sara", "a..b@example.com", "a@b.com or c@d.com"])(
    "is not in: %s",
    (text) => {
      expect(emailIn(text)).toBeUndefined();
    },
  );
});
