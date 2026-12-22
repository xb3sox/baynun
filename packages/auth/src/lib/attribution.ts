import * as z from "zod";

/**
 * Signup source (issue #564): the self-reported "How did you hear about us?"
 * answer, a partner referral code and the first visit's UTM source and
 * campaign. Only campaign labels from our own links: no personal data.
 */
export const HEARD_FROM_OPTIONS = [
  "x",
  "instagram",
  "tiktok",
  "snapchat",
  "linkedin",
  "youtube",
  "salla_app_store",
  "friend",
  "agency_partner",
  "search",
  "other",
] as const;

export type HeardFrom = (typeof HEARD_FROM_OPTIONS)[number];

/** First-party cookie holding the first visit's partner code and UTM values. */
export const ATTRIBUTION_COOKIE = "baynun_attribution";
export const ATTRIBUTION_COOKIE_MAX_AGE = 60 * 60 * 24 * 90;

/** Query parameters read on the first visit. */
export const ATTRIBUTION_PARAMS = {
  partnerCode: "ref",
  utmSource: "utm_source",
  utmCampaign: "utm_campaign",
} as const;

export const HEARD_FROM_OTHER_MAX_LENGTH = 100;

const label = z
  .string()
  .trim()
  .toLowerCase()
  .max(100)
  .regex(/^[\p{L}\p{N}._+-]+$/u);

const firstTouchSchema = z.object({
  partnerCode: label.max(40).optional().catch(undefined),
  utmSource: label.optional().catch(undefined),
  utmCampaign: label.optional().catch(undefined),
});

export type FirstTouch = z.infer<typeof firstTouchSchema>;

const signupAnswerSchema = z.object({
  heardFrom: z.enum(HEARD_FROM_OPTIONS).optional().catch(undefined),
  heardFromOther: z
    .string()
    .trim()
    .max(HEARD_FROM_OTHER_MAX_LENGTH)
    .optional()
    .catch(undefined),
});

export type SignupAnswer = z.infer<typeof signupAnswerSchema>;

const hasValues = (value: object) =>
  Object.values(value).some((entry) => entry !== undefined && entry !== "");

/** Partner code and UTM values from a URL; null when it carries none. */
export const readFirstTouch = (params: URLSearchParams): FirstTouch | null => {
  const touch = firstTouchSchema.parse({
    partnerCode: params.get(ATTRIBUTION_PARAMS.partnerCode) ?? undefined,
    utmSource: params.get(ATTRIBUTION_PARAMS.utmSource) ?? undefined,
    utmCampaign: params.get(ATTRIBUTION_PARAMS.utmCampaign) ?? undefined,
  });
  return hasValues(touch) ? touch : null;
};

/** Cookie value; the cookie layer URL-encodes it on set and decodes on read. */
export const encodeFirstTouch = (touch: FirstTouch) => JSON.stringify(touch);

/** The decoded cookie value, validated again: the browser can send anything. */
export const decodeFirstTouch = (
  value: string | null | undefined,
): FirstTouch | null => {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    const result = firstTouchSchema.safeParse(parsed);
    if (!result.success) return null;
    return hasValues(result.data) ? result.data : null;
  } catch {
    return null;
  }
};

/**
 * The optional signup answer from a request body. Invalid values are dropped
 * instead of failing the signup; the "Other" text is kept only with "other".
 */
export const readSignupAnswer = (body: unknown): SignupAnswer | null => {
  if (!body || typeof body !== "object") return null;
  const { heardFrom, heardFromOther } = signupAnswerSchema.parse(body);
  if (!heardFrom) return null;
  const other = heardFrom === "other" ? heardFromOther : undefined;
  return other ? { heardFrom, heardFromOther: other } : { heardFrom };
};
