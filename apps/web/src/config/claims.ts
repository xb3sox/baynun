/**
 * Claims registry (#112): what the product can back today. Marketing copy
 * reads these flags to pick its variant, so a claim ships only when its flag
 * is on, and flipping one flag updates the landing, pricing and structured
 * data together. Turn a flag on only with the evidence listed for it in
 * `docs/MARKETING_HONESTY.md`.
 */
export interface Claims {
  /** WhatsApp channel is live for customers. */
  readonly whatsappLive: boolean;
  /**
   * Plan prices (SAR, before VAT) are published on the pricing page,
   * `/pricing.json` and `/llms.txt`. Separate from `paymentsLive`: prices
   * can be public while paid plans still start through sales (#121).
   */
  readonly pricesPublished: boolean;
  /** Customers can pay for a plan online. */
  readonly paymentsLive: boolean;
  /** ZATCA e-invoicing (Fatoora) integration is live. */
  readonly zatcaLive: boolean;
  /** A legal review of personal-data handling against the Saudi PDPL is done. */
  readonly pdplReviewed: boolean;
  /** Real, consented customer proof (logos, quotes, numbers) exists. */
  readonly hasCustomerProof: boolean;
  /**
   * Where customer data is hosted is published (country or region). Off
   * until production and backups are confirmed (#121, #911).
   */
  readonly dataResidency: boolean;
  /**
   * The agent answers order status questions from a connected Salla store.
   * Off until the Salla app is live for customers (#98, #1032).
   */
  readonly orderStatusLive: boolean;
}

export type ClaimFlag = keyof Claims;

/**
 * Off until verified. `pricesPublished`: owner approved SAR 149 / 449 on
 * 2026-12-16 (#121); online payment stays closed.
 */
export const claims: Claims = {
  whatsappLive: false,
  pricesPublished: true,
  paymentsLive: false,
  zatcaLive: false,
  pdplReviewed: false,
  hasCustomerProof: false,
  dataResidency: false,
  orderStatusLive: false,
};

/**
 * The translation key for a claim-backed string: `<key>Live` when the claim
 * holds, else `<key>` (the honest "not yet" wording).
 */
export const claimKey = <K extends string>(
  key: K,
  isLive: boolean,
): K | `${K}Live` => (isLive ? `${key}Live` : key);

/**
 * Marketing (namespace `marketing`) keys whose `Live` variant states the
 * claim. Anything listed here renders only through `claimKey`.
 */
export const CLAIM_KEYS: Record<ClaimFlag, readonly string[]> = {
  whatsappLive: [
    "landing.faq.items.whatsapp.a",
    "landing.security.items.whatsapp.body",
  ],
  pricesPublished: [],
  paymentsLive: [
    "landing.pricing.title",
    "landing.pricing.body",
    "landing.faq.items.price.a",
  ],
  zatcaLive: [],
  pdplReviewed: ["landing.security.note"],
  hasCustomerProof: [],
  dataResidency: [],
  orderStatusLive: [],
};

/**
 * Plan feature keys (billing config `FEATURES`) that state a claim. The
 * pricing and billing pages list one only while its claim holds.
 */
export const CLAIM_FEATURES: Readonly<Record<string, ClaimFlag>> = {
  WHATSAPP: "whatsappLive",
  ORDER_LOOKUP: "orderStatusLive",
};

/**
 * Wording that states a claim. Marketing copy may contain it only in the
 * claim's `Live` variants (enforced by `claims.test.ts`).
 */
export const CLAIM_PATTERNS: Record<ClaimFlag, RegExp> = {
  whatsappLive: /WhatsApp Business|واتساب للأعمال|available on WhatsApp/i,
  pricesPublished:
    /\bSAR\s?\d[\d,]*(?: a| per)? (?:month|year)|\d[\d,]*\s?(?:ر\.س|ريال) (?:شهريًا|سنويًا|في الشهر)/i,
  paymentsLive:
    /pay online|pay by card|Apple Pay|\bmada\b|ادفع إلكترونيًا|الدفع الإلكتروني/i,
  zatcaLive: /ZATCA|Fatoora|e-invoic|زاتكا|فاتورة|الفوترة الإلكترونية/i,
  pdplReviewed:
    /\bcompliant\b|\bcertified\b|legal review|متوافق|معتمد|جهة قانونية|مراجعة قانونية/i,
  hasCustomerProof:
    /trusted by|testimonial|customers say|\d[\d,]*\+? (?:businesses|companies|customers)|يثق ب|عملاؤنا يقولون|شهادات العملاء/i,
  dataResidency:
    /\b(?:is|are) hosted (?:in|inside|within)\b|\bhosted in (?:Saudi Arabia|the Kingdom|KSA)\b|\b(?:stored|kept|resides?) (?:in|inside|within) (?:Saudi Arabia|the Kingdom|KSA)\b|\bDammam\b|(?:تُ?ستضاف|تُ?خزَّ?ن|تُ?حفظ|مخزنة|محفوظة)[^.؟\n]*(?:داخل|في) (?:المملكة|السعودية)|مستضافة (?:داخل|في) (?:المملكة|السعودية)|الدمام|\|\s*(?:Saudi Arabia|KSA|السعودية)[^|\n]*\|\s*$/im,
  orderStatusLive:
    /\border (?:status|lookup|tracking)\b|(?:حالة|تتبع) (?:ال)?طلب/i,
};
