/**
 * Finds a contact's phone number or email in stored text (issue #1027), for
 * the copies an erase has no link to. Two steps: `couldMention` narrows the
 * rows in SQL (it may match too much), `mentions` decides (whole numbers
 * and addresses only, so `+966512345678` never matches `+9665123456789`).
 */
import { or, sql } from "@workspace/db";

import {
  canonicalPhone,
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
} from "../integrations/salla/events";

import type { SQL } from "@workspace/db";

export interface ContactIdentifier {
  kind: "phone" | "email";
  /** The value as the contact or lead stores it. */
  value: string;
  /** What `couldMention` looks for: bare digits, or the lower-cased email. */
  needles: string[];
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
/** Starts a value although it ends in letters or digits: `%20`, `%2B`. */
const URL_ESCAPE = "(?<=%[0-9a-f]{2})";

const digitsOf = (value: string) =>
  Array.from(value)
    .map(
      (digit) =>
        `[${digit}${ARABIC_INDIC[Number(digit)]}${EXTENDED_ARABIC_INDIC[Number(digit)]}]`,
    )
    .join(GAP);

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * A number in any usual spelling: with its country code (`+`, `00` or bare),
 * or in its local form when the code is the default one. The local form of
 * another country's number is not matched: it could be a Saudi one.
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
  if (code === DEFAULT_COUNTRY_CODE) {
    forms.push(
      // `05…`, unless another country's code is written before it.
      `(?:(?<!${DIGIT}|(?:\\+|[0٠۰]{2})${DIGIT}{1,3}${GAP})|${URL_ESCAPE})[0٠۰]${GAP}${spelled}`,
      // `5…` alone, never the end of a longer spaced number.
      `(?:(?<!${DIGIT}${GAP})|${URL_ESCAPE})${spelled}`,
    );
  }
  return {
    kind: "phone",
    value,
    needles: [national],
    pattern: new RegExp(`(?:${forms.join("|")})(?!${DIGIT})`, "iu"),
  };
}

function emailIdentifier(value: string): ContactIdentifier | null {
  const email = value.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const encoded = encodeURIComponent(email).toLowerCase();
  const locals = [
    ...new Set([local, encodeURIComponent(local).toLowerCase()]),
  ].map(escapeRegExp);
  return {
    kind: "email",
    value,
    needles: [...new Set([email, encoded, email.replace("@", "%40")])],
    // An escaped line break (`\n`) in stored JSON is not part of the address.
    pattern: new RegExp(
      `(?:(?<![\\p{L}\\p{N}._%+\\-])|(?<=\\\\[nrt])|${URL_ESCAPE})(?:${locals.join("|")})(?:@|%40)${escapeRegExp(domain)}(?![\\p{L}\\p{N}\\-]|\\.[\\p{L}\\p{N}])`,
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

/** Whether a text holds one of the identifiers as a whole value. */
export function mentions(
  text: string | null,
  identifiers: readonly ContactIdentifier[],
): boolean {
  return text !== null && identifiers.some(({ pattern }) => pattern.test(text));
}

/** Whether a text names someone: the whole name, not part of a longer word. */
export function mentionsName(text: string, name: string): boolean {
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(name)}(?![\\p{L}\\p{N}])`,
    "iu",
  ).test(text);
}

/** SQL that is true for every text `mentions` accepts (and some others). */
export function couldMention(
  text: SQL,
  identifiers: readonly ContactIdentifier[],
): SQL {
  const digits = sql`regexp_replace(translate(${text}, ${ARABIC_INDIC + EXTENDED_ARABIC_INDIC}, '01234567890123456789'), '[^0-9]', '', 'g')`;
  return (
    or(
      ...identifiers.flatMap(({ kind, needles }) =>
        needles.map((needle) =>
          kind === "phone"
            ? sql`position(${needle} in ${digits}) > 0`
            : sql`position(${needle} in lower(${text})) > 0`,
        ),
      ),
    ) ?? sql`false`
  );
}
