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

/** The Gulf first: most customers are there. */
const GULF = ["SA", "AE", "KW", "QA", "BH", "OM"];

/** The rest of ISO 3166-1. `Intl` names them, but cannot list them. */
const OTHERS =
  "AD AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ PA PE PF PG PH PK PL PM PN PR PS PT PW PY RE RO RS RU RW SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " ",
  );

export interface CountryOption {
  /** The stored value: two upper-case letters. */
  value: string;
  label: string;
  /** People also search by the code. */
  keywords: string;
}

const optionsByLocale = new Map<string, readonly CountryOption[]>();

/** Every country by its name in the UI language; made once per language. */
export function countryOptions(locale: string): readonly CountryOption[] {
  const known = optionsByLocale.get(locale);
  if (known) return known;
  const toOption = (code: string): CountryOption => ({
    value: code,
    label: countryName(code, locale),
    keywords: code,
  });
  const options = [
    ...GULF.map(toOption),
    ...OTHERS.map(toOption).sort((a, b) =>
      a.label.localeCompare(b.label, locale),
    ),
  ];
  optionsByLocale.set(locale, options);
  return options;
}
