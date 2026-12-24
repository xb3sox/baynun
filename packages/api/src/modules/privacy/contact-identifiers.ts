/**
 * Finds a contact's phone number or email in stored text (issue #1027), for
 * the copies an erase has no link to. Two steps: `couldMention` narrows the
 * rows in SQL (it may match too much), `mentions` decides (whole numbers
 * and addresses only, so `+966512345678` never matches `+9665123456789`).
 */
import { sql } from "@workspace/db";

import {
  canonicalPhone,
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
} from "../integrations/salla/events";

import type { AnyColumn, SQL } from "@workspace/db";

export interface ContactIdentifier {
  kind: "phone" | "email";
  /** The value as the contact or lead stores it. */
  value: string;
  /** Postgres regexps for `couldMention`: at least what `pattern` finds. */
  search: string;
  /** Closer to `pattern` than `search`, and slower. */
  narrow: string;
  pattern: RegExp;
}

/** Fewer digits than a phone number has could be any number in a text. */
const MIN_PHONE_DIGITS = 8;
const ARABIC_INDIC = "٠١٢٣٤٥٦٧٨٩";
const EXTENDED_ARABIC_INDIC = "۰۱۲۳۴۵۶۷۸۹";
const DIGIT = `[0-9${ARABIC_INDIC}${EXTENDED_ARABIC_INDIC}]`;
/** What people and formatters put between the digits of one number. */
const GAP =
  "[\\s\\-./()\\u2010-\\u2015\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]{0,3}";
/** Matches at least what `GAP` does, for Postgres. */
const SQL_GAP = "[^0-9A-Za-z]{0,3}";
/**
 * Up to the value of a phone field in JSON (also inside a JSON string) or in
 * a link: `"customer_phone": "`, `&phone=`. Read by Postgres too.
 */
const PHONE_FIELD = String.raw`["?&][a-z_]*(?:phone|mobile|whatsapp|msisdn)(?:_?(?:number|no))?(?:=|\\*" *: *(?:\\*")?)`;
/** After a field's value, when nothing else is in it. */
const FIELD_END = String.raw`(?=\\*"|[,}&#]|$)`;
/** Starts a value although it ends in letters or digits: `%20`, `%2B`. */
const URL_ESCAPE = "(?<=%[0-9a-f]{2})";

const digitsOf = (value: string, gap = GAP) =>
  Array.from(value)
    .map(
      (digit) =>
        `[${digit}${ARABIC_INDIC[Number(digit)]}${EXTENDED_ARABIC_INDIC[Number(digit)]}]`,
    )
    .join(gap);

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * A number in any usual spelling: with its country code (`+`, `00` or bare),
 * or in its local form when the code is the default one. Without the code or
 * the `0`, the digits may be an order number: they count only as the whole
 * value of a phone field. The local form of another country's number is not
 * matched: it could be a Saudi one.
 */
function phoneIdentifier(value: string): ContactIdentifier | null {
  const canonical = canonicalPhone(value);
  if (!canonical || canonical.length < MIN_PHONE_DIGITS) return null;
  const code = COUNTRY_CODES.find((known) => canonical.startsWith(known)) ?? "";
  const national = canonical.slice(code.length);
  if (national.length < MIN_PHONE_DIGITS - 1) return null;

  const spelled = digitsOf(national);
  const forms = [
    `(?:(?<!${DIGIT})|${URL_ESCAPE})(?:[0٠۰]${GAP}[0٠۰]${GAP})?${code ? `${digitsOf(code)}${GAP}(?:[0٠۰]${GAP})?` : ""}${spelled}`,
  ];
  /** What `forms` allow before the national digits, for `narrow`. */
  const before = [digitsOf(code, SQL_GAP)];
  if (code === DEFAULT_COUNTRY_CODE) {
    before.push("[0٠۰]", PHONE_FIELD);
    forms.push(
      // `05…`, unless another country's code is written before it.
      `(?:(?<!${DIGIT}|(?:\\+|[0٠۰]{2})${DIGIT}{1,3}${GAP})|${URL_ESCAPE})[0٠۰]${GAP}${spelled}`,
      `(?<=${PHONE_FIELD})${spelled}${FIELD_END}`,
    );
  }
  return {
    kind: "phone",
    value,
    search: digitsOf(national, SQL_GAP),
    narrow: `(?:${before.join("|")})${SQL_GAP}${digitsOf(national, SQL_GAP)}`,
    pattern: new RegExp(`(?:${forms.join("|")})(?!${DIGIT})`, "iu"),
  };
}

function emailIdentifier(value: string): ContactIdentifier | null {
  const email = value.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const locals = [
    ...new Set([local, encodeURIComponent(local).toLowerCase()]),
  ].map(escapeRegExp);
  const address = `(?:${locals.join("|")})(?:@|%40)${escapeRegExp(domain)}`;
  return {
    kind: "email",
    value,
    search: address,
    narrow: address,
    // An escaped line break (`\n`) in stored JSON is not part of the address.
    pattern: new RegExp(
      `(?:(?<![\\p{L}\\p{N}._%+\\-])|(?<=\\\\[nrt])|${URL_ESCAPE})${address}(?![\\p{L}\\p{N}\\-]|\\.[\\p{L}\\p{N}])`,
      "iu",
    ),
  };
}

/** One identifier per different phone and email; unusable values drop out. */
export function contactIdentifiers(input: {
  phones: readonly (string | null)[];
  emails: readonly (string | null)[];
}): ContactIdentifier[] {
  const unique = new Map<string, ContactIdentifier>();
  const add = (identifier: ContactIdentifier | null) => {
    if (identifier) unique.set(identifier.pattern.source, identifier);
  };
  for (const phone of input.phones) if (phone) add(phoneIdentifier(phone));
  for (const email of input.emails) if (email) add(emailIdentifier(email));
  return [...unique.values()];
}

/** A phone column as the phone field it is, to search it with other text. */
export const phoneField = (value: SQL | AnyColumn) =>
  sql`jsonb_build_object('phone', ${value}::text)::text`;

/** Whether a text holds one of the identifiers as a whole value. */
export function mentions(
  text: string | null,
  identifiers: readonly ContactIdentifier[],
): boolean {
  return text !== null && identifiers.some(({ pattern }) => pattern.test(text));
}

/** One regexp, so a long text is read once. */
const anyOf = (regexps: string[]) => `(?i)${regexps.join("|")}`;

/**
 * SQL that is true for every text `mentions` accepts (and some others). It
 * reads the whole text, so give it only the rows that can be deleted.
 */
export function couldMention(
  text: SQL,
  identifiers: readonly ContactIdentifier[],
): SQL {
  if (identifiers.length === 0) return sql`false`;
  // The slower regexp reads only what the first one finds.
  return sql`(${text} ~ ${anyOf(identifiers.map(({ search }) => search))} and ${text} ~ ${anyOf(identifiers.map(({ narrow }) => narrow))})`;
}
