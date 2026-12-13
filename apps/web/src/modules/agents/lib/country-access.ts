import * as z from "zod";

/**
 * Widget access by visitor country (issue #515). The server
 * (packages/api abuse/country.ts) is the authority; these helpers only shape
 * the owner's input.
 */
export const COUNTRY_ACCESS_MODES = ["off", "allow", "block"] as const;
export type CountryAccessMode = (typeof COUNTRY_ACCESS_MODES)[number];

/** The owner's saved rule (agent GET); a malformed value reads as unset. */
export const countryAccessSettingSchema = z
  .object({
    mode: z.enum(COUNTRY_ACCESS_MODES),
    countries: z.array(z.string()),
  })
  .nullable()
  .optional()
  .catch(null);

export type CountryAccessSetting = NonNullable<
  z.infer<typeof countryAccessSettingSchema>
>;

const COUNTRY_CODE = /^[A-Z]{2}$/;

/** "sa, AE ae" → SA, AE. Splits on commas (Latin or Arabic) and spaces. */
export function parseCountryCodes(input: string): {
  codes: string[];
  invalid: string[];
} {
  const codes: string[] = [];
  const invalid: string[] = [];
  for (const part of input.split(/[\s,،]+/)) {
    if (!part) continue;
    const code = part.toUpperCase();
    if (!COUNTRY_CODE.test(code)) invalid.push(part);
    else if (!codes.includes(code)) codes.push(code);
  }
  return { codes, invalid };
}

/** The country's name in the UI language, else the code. */
export function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}
