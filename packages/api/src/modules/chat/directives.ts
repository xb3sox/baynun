/**
 * Chat directive protocol (ported from the old app's `directives.ts`).
 *
 * The model ends a reply with a machine-only line when it has something for
 * the server to do:
 *
 *   [[LEAD]] name | phone | email
 *   [[APPT]] service | 2026-12-02T16:00:00+03:00 | the visitor's own words for the time | notes
 *   [[ESCALATE]]   or   [[ESCALATE:CUSTOMER_REQUEST]]
 *   [[SUGGEST]] follow-up | follow-up | follow-up   (issue #101, see follow-ups.ts)
 *   [[CLARIFY]]   the reply is one clarifying question (issue #622, see clarify.ts)
 *
 * A complete directive token swallows the rest of its line (the payload never
 * reaches the visitor). Any other complete `[[...]]` pair drops only the
 * token. The same state machine scrubs the live stream and the final text, so
 * the streamed text and the stored text never diverge, however the provider
 * splits the chunks.
 *
 * Differences from the old scrubber (both keep a stray "[[" from stalling or
 * eating a reply): a "[[" with no "]]" before the next newline, another "[["
 * or 64 characters is not a token — its brackets are dropped and the text
 * after it stays visible (the old one held everything after it until the end
 * of the turn, then dropped it all).
 */

import { normalizeArabicForMatch } from "./arabic-normalize";
import { someGuardWindow } from "./guard-input";

export const DIRECTIVE_TOKEN_RE =
  /^\[\[(LEAD|APPT|SUGGEST|CLARIFY|ESCALATE(?::[A-Z_]+)?)\]\]$/;

/** Longest bracket token the scanner waits for before giving up. */
const MAX_TOKEN_LENGTH = 64;

export const ESCALATION_REASONS = [
  "CUSTOMER_REQUEST",
  "INSUFFICIENT_INFO",
  "BUSINESS_RULE",
  "REPEATED_UNRESOLVED",
] as const;
export type EscalationReasonKey = (typeof ESCALATION_REASONS)[number];

const DIRECTIVE_KEYWORDS = ["LEAD", "APPT", "ESCALATE", "SUGGEST", "CLARIFY"];

/**
 * Bracket content that is (or was cut off while becoming) a directive:
 * starts with a keyword, or is a non-empty prefix of one ("LE", "ESCAL").
 */
function looksLikeDirective(raw: string): boolean {
  // Case- and leading-space-insensitive: "[[ lead]]" is still a directive.
  const content = raw.trimStart().toUpperCase();
  return DIRECTIVE_KEYWORDS.some(
    (k) =>
      content.startsWith(k) || (content.length > 0 && k.startsWith(content)),
  );
}

interface RawDirective {
  token: string;
  payload: string;
}

function createScanner(onDirective?: (d: RawDirective) => void) {
  let buf = "";
  // Inside a directive line: swallowing to end of line.
  let dropping: { token: string; payload: string } | null = null;
  // The held "[[" had spaces after it: whatever it becomes is malformed.
  let spacedToken = false;

  const endDirective = () => {
    // Malformed directive lines (empty token) are swallowed, never acted on.
    if (dropping?.token) onDirective?.(dropping);
    dropping = null;
  };
  const dropMalformedLine = () => {
    dropping = { token: "", payload: "" };
  };

  const run = (final: boolean): string => {
    let out = "";
    for (;;) {
      if (dropping) {
        const nl = buf.indexOf("\n");
        if (nl < 0) {
          dropping.payload += buf;
          buf = "";
          if (final) endDirective();
          return out;
        }
        dropping.payload += buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        endDirective();
        continue;
      }
      const idx = buf.indexOf("[[");
      if (idx < 0) {
        // A trailing "[" may start a token: hold it until more text arrives.
        const hold = !final && buf.endsWith("[") ? 1 : 0;
        out += buf.slice(0, buf.length - hold);
        buf = buf.slice(buf.length - hold);
        return out;
      }
      out += buf.slice(0, idx);
      // Spaces right after "[[" never count toward the token window, so
      // "[[      LEAD]]" is classified like "[[LEAD]]" however long the gap.
      // A spaced token is never a valid directive, only a malformed one.
      const rest = buf.slice(idx + 2);
      const trimmed = rest.replace(/^[ \t]+/, "");
      if (trimmed.length !== rest.length) spacedToken = true;
      buf = `[[${trimmed}`;
      const window = buf.slice(0, MAX_TOKEN_LENGTH);
      const close = window.indexOf("]]", 2);
      const newline = window.indexOf("\n");
      const reopen = window.indexOf("[[", 1);
      const first = Math.min(
        ...[close, newline, reopen].filter((n) => n >= 0),
        Number.POSITIVE_INFINITY,
      );
      const content = buf.slice(
        2,
        first === Number.POSITIVE_INFINITY ? MAX_TOKEN_LENGTH : first,
      );
      if (
        first === Number.POSITIVE_INFINITY &&
        !final &&
        buf.length < MAX_TOKEN_LENGTH
      ) {
        return out; // wait for more text
      }
      // Decided below: this "[[" is resolved one way or another.
      const spaced = spacedToken;
      spacedToken = false;
      if (first === Number.POSITIVE_INFINITY) {
        // Unterminated / overlong: a would-be directive (even one cut off
        // at "[[LE") swallows its line; anything else loses its brackets.
        if (looksLikeDirective(content)) dropMalformedLine();
        else buf = buf.slice(2);
        continue;
      }
      if (first !== close && looksLikeDirective(content)) {
        dropMalformedLine();
        continue;
      }
      if (first === reopen) {
        // Another "[[" starts first: drop these brackets ("[[[" drops one).
        buf = buf.slice(Math.min(reopen, 2));
        continue;
      }
      if (first === newline) {
        buf = buf.slice(2);
        continue;
      }
      const token = buf.slice(0, close + 2);
      buf = buf.slice(close + 2);
      if (DIRECTIVE_TOKEN_RE.test(token) && !spaced) {
        dropping = { token, payload: "" };
      } else if (looksLikeDirective(token.slice(2, -2))) dropMalformedLine();
    }
  };

  return {
    feed: (chunk: string) => {
      buf += chunk;
      return run(false);
    },
    flush: () => {
      const out = run(true);
      buf = "";
      return out;
    },
  };
}

/** Stream scrubber: `feed` each chunk, `flush` once at the end of the turn. */
export function createDirectiveScrubber() {
  const scanner = createScanner();
  return { feed: scanner.feed, flush: scanner.flush };
}

/** The visitor-visible text of a complete reply. */
export function scrubDirectives(text: string): string {
  const s = createDirectiveScrubber();
  return s.feed(text) + s.flush();
}

/**
 * Prompt-side neutralisation for untrusted text (visitor messages, retrieved
 * documents): a directive token there cannot be copied into the reply as a
 * working directive.
 */
export function neutralizeDirectiveTokens(text: string): string {
  return text.replace(/\[\[(LEAD|APPT|ESCALATE|SUGGEST|CLARIFY)/g, "〔$1");
}

// ---------------------------------------------------------------------------
// Payload parsing
// ---------------------------------------------------------------------------

export interface LeadDirective {
  name?: string;
  phone?: string;
  email?: string;
}

export interface AppointmentDirective {
  service?: string;
  /** UTC instant, null when the time could not be parsed. */
  requestedAt: Date | null;
  /** The time as written (always kept when present). */
  requestedTimeText?: string;
  notes?: string;
}

export interface ParsedDirectives {
  /** What the visitor sees (identical to the streamed text). */
  visible: string;
  lead?: LeadDirective;
  appointment?: AppointmentDirective;
  escalate?: { reason: EscalationReasonKey };
  /** The raw `[[SUGGEST]]` payload; `parseFollowUpSuggestions` cleans it. */
  followUps?: string;
  /** The reply is one clarifying question (issue #622). */
  clarify?: true;
}

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

/** Arabic-Indic and Persian digits to ASCII. */
export function toAsciiDigits(value: string): string {
  return value.replace(ARABIC_DIGITS, (ch) => {
    const code = ch.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

export function normalizePhone(raw: string): string | null {
  const compact = toAsciiDigits(raw).replace(/[\s\-().]/g, "");
  return /^\+?\d{7,20}$/.test(compact) ? compact : null;
}

/**
 * Every phone-number-shaped run in free text, normalized. A number never
 * spans lines, so separate visitor messages (joined by newlines) cannot be
 * stitched into one.
 */
export function extractPhoneCandidates(text: string): string[] {
  const matches = toAsciiDigits(text).match(/\+?\d[\d \t\-().]{5,22}\d/g) ?? [];
  return matches
    .filter((m) => !/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(m.trim())) // dates
    .map((m) => normalizePhone(m))
    .filter((p): p is string => p !== null);
}

const EMAIL_IN_TEXT_RE =
  /[^\s@|<>(),;:"']{1,64}@[^\s@|<>(),;:"']{1,190}\.[a-z]{2,63}/gi;

/** Every email-shaped run in free text, lowercased. */
export function extractEmailCandidates(text: string): string[] {
  return (text.match(EMAIL_IN_TEXT_RE) ?? []).map((e) => e.toLowerCase());
}

/** The visitor shared a phone number or email (lead capture turn). */
export function containsContactDetails(text: string): boolean {
  return someGuardWindow(
    text,
    (window) =>
      extractPhoneCandidates(window).length > 0 ||
      extractEmailCandidates(window).length > 0,
  );
}

// Booking requests, English and Arabic. Requests for a person are
// `hasHandoffRequest` (issue #645): bare person nouns ("staff picks",
// "خصم للموظفين", "per person") are ordinary shop messages.
const BOOKING_INTENT_RE =
  /\b(appointments?|book(ing)?|schedule|reserv(e|ation))\b|موعد|مواعيد|حجز|احجز|أحجز/i;

/** A booking request: it reaches the model by design. */
export function hasBookingIntent(text: string): boolean {
  return someGuardWindow(text, (window) => BOOKING_INTENT_RE.test(window));
}

/** A booking or handoff request (contact details alone do not count). */
export function hasActionIntent(text: string): boolean {
  return hasBookingIntent(text) || hasHandoffRequest(text);
}

/** `body` as a whole word: no letter (Arabic or Latin) right before or after. */
const word = (body: string) => `(?<!\\p{L})(?:${body})(?!\\p{L})`;
/** The rest of the clause: stops at sentence and clause punctuation. */
const gap = (max: number) => `[^.؟?!،,\\n]{0,${max}}`;

/**
 * The visitor's own verb ("I talk", "someone talks to me", "transfer me"):
 * not "he called me" (كلمني احد امس) or "it talks" (لعبة تتكلم).
 */
const AR_TALK = word(
  "اكلم(?:ه|ك|كم)?|[ان]تكلم|[ان]حكي(?=\\s+مع)|يكلمني|(?:ا|ال)(?:تحدث|تواصل)|ت?حول(?:ني|وني)|اربط(?:ني|وني)|صل(?:ني|وني)",
);
/** Singular only: "للموظفين" (a staff discount) and "مسؤولية" are not people to talk to. */
const AR_PERSON = word(
  "(?:ال|لل|بال|ل|ب)?(?:(?:موظف|مس[ؤئ]ول|مدير|ممثل)(?:كم|ك)?|انسان|بشر|بشري|شخص|اداره|خدمه العملاء)|الموظفين|احد|حد",
);
const AR_WANT = word("ابي|ابغي|ابغا|اريد|ودي|احتاج|بدي|عايز|عاوز|بغيت");
/** A person right after the want verb ("ابي موظف"), not "ابي هدية لشخص". */
const AR_WANTED_PERSON = word(
  "(?:ال)?(?:(?:موظف|مس[ؤئ]ول|مدير|ممثل)(?:كم|ك)?|انسان|بشر|خدمه العملاء|شخص حقيقي|دعم بشري)",
);
const AR_REAL = word("(?:دعم|موظف|شخص|انسان) (?:بشري|حقيقي)");
const AR_BARE =
  "(?:ابي|ابغي|اريد|ودي)?\\s*(?:ال)?(?:موظف|مس[ؤئ]ول|مدير|انسان|بشر|خدمه العملاء|شخص حقيقي|دعم بشري)";
/** "7ad" (someone), not "el 7ad" (Sunday). */
const AZ_PERSON =
  "(?:\\b(?:el\\s*)?(?:m[ou]?wa?(?:zz?|dh)af|shakhs|[ie]nsan|bashar|mas[2']?o+u?l|m[ou]d[ie]e?r|[ie]dara|customer service)|(?<!\\bel\\s?)\\b7ad)\\b";
const AZ_STRONG =
  "\\b(?:el\\s*)?(?:m[ou]?wa?(?:zz?|dh)af|[ie]nsan|mas[2']?o+u?l|m[ou]d[ie]e?r|[ie]dara)\\b";
const EN_PERSON =
  "(?:a|an|the|your|some)?\\s*(?:real\\s+|live\\s+)?(?:human|person|agent|representative|staff|someone|somebody|manager|customer (?:service|support))\\b";

const EN_WANTED =
  "(?:human(?:\\s+being)?|real person|real human|live (?:agent|person)|real agent|representative|customer service)";
/** What may follow the person: the clause ends, or "to help", "please", ... */
const EN_AFTER =
  "(?=\\s*(?:$|[.!?,;]|(?:to|please|now|asap|who|that|for|here|right)\\b))";

/**
 * A request for a person in MSA, Saudi dialect, Arabizi or English
 * (issue #615, calibrated on docs/fixtures/handoff-refusal-ar-v1.json and
 * checked on the held-out handoff-refusal-ar-holdout-v1.json). A person
 * noun counts only next to a verb of talking or asking ("ابي اكلم موظف"),
 * or when it is the whole message ("موظف لو سمحت"): "خصم للموظفين",
 * "human hair" and "per person" are not requests. Matched on
 * `normalizeArabicForMatch` text.
 */
const HANDOFF_REQUEST_PATTERNS = [
  new RegExp(`${AR_TALK}${gap(25)}${AR_PERSON}`, "u"),
  new RegExp(
    `${word("احد|حد|شخص")}${gap(12)}${word("اكلمه|يكلمني|يرد علي")}`,
    "u",
  ),
  // "ما احد رد علي" (nobody answered me): not "احد رد علي وقال".
  new RegExp(
    `${word("ما ?(?:ا)?حد|محد")}\\s+${word("(?:ي)?رد(?:وا)? علي(?:نا|ه)?")}`,
    "u",
  ),
  // The courier only as talk or transfer: "كيف اتواصل مع المندوب" asks how
  // to reach the courier, it is not a handoff.
  new RegExp(
    `${word("اكلم|[ان]تكلم مع|ت?حول(?:ني|وني)|و?صل(?:ني|وني)")}\\s+${word("(?:ال|لل|بال|ل|ب)?مندوب")}`,
    "u",
  ),
  new RegExp(
    `${word("وصل(?:ني|وني)")}\\s+${word("ب(?:ال)?(?:(?:موظف|مس[ؤئ]ول|مدير)(?:كم|ك)?|انسان|شخص|خدمه العملاء|اداره)")}`,
    "u",
  ),
  new RegExp(`${AR_WANT}${gap(15)}${AR_REAL}`, "u"),
  new RegExp(`${AR_WANT}\\s+${AR_WANTED_PERSON}`, "u"),
  // "وين الموظف؟ ابي اكلمه": the person, then "I want to talk to him".
  new RegExp(
    `${AR_WANTED_PERSON}[^\\n]{0,20}${AR_WANT}\\s+${word("اكلمه|اكلمهم")}`,
    "u",
  ),
  new RegExp(
    `^\\s*${AR_BARE}\\s*(?:لو سمحت|من فضلك|please)?\\s*[.!؟?]*\\s*$`,
    "u",
  ),
  new RegExp(
    `\\b(?:a?kall?[ie]?m|ykall?[ie]?mni|atkall?am|atwa?sal|7aw+e?lni|7wlni)\\b[^.?!,\\n]{0,25}${AZ_PERSON}`,
    "i",
  ),
  /\ba7a?d\s+ykall?[ie]?mni\b/i,
  new RegExp(
    `\\b(?:abi|ab8a|abgha|abga|wdi|areed|a7taj)\\b[^.?!,\\n]{0,15}${AZ_STRONG}`,
    "i",
  ),
  new RegExp(
    `(?:^\\s*|\\b(?:i|me|to|please)\\s+)(?:talk|speak|chat)\\s+(?:to|with)\\s+${EN_PERSON}|\\b(?:connect|transfer|put)\\s+me\\s+(?:to|with|through to)\\s+${EN_PERSON}`,
    "i",
  ),
  /^\s*(?:i\s+(?:want|need)\s+)?(?:a\s+)?(?:human|real person|live agent|real agent|representative|customer service)\s*(?:please)?[.!?]*\s*$/i,
  // "order 12345 is late, I want a human", "get me a human to help".
  new RegExp(
    `\\b(?:i\\s+(?:want|need)|get\\s+me)\\s+(?:a\\s+|an\\s+)?${EN_WANTED}${EN_AFTER}`,
    "i",
  ),
  // "is there a real person I can talk to?"
  /\b(?:human|real person|live agent|someone)\s+(?:i|we)\s+can\s+(?:talk|speak|chat)\b/i,
  // "order 12345 is late. human please"
  /(?:^|[.!?,;]\s*)(?:a\s+)?(?:human|real person|live agent|representative|customer service)\s*,?\s*please\b/i,
];

export function hasHandoffRequest(text: string): boolean {
  return someGuardWindow(text, (window) => {
    const normalized = normalizeArabicForMatch(window);
    return HANDOFF_REQUEST_PATTERNS.some((pattern) => pattern.test(normalized));
  });
}

/**
 * A turn the directives exist for (contact details, a booking, a handoff
 * request): it must reach the model even when retrieval found nothing.
 */
export function isDirectiveTurn(text: string): boolean {
  return containsContactDetails(text) || hasActionIntent(text);
}

const EMAIL_RE = /^[^\s@|]{1,64}@[^\s@|]{1,190}\.[^\s@|]{2,63}$/;

function clip(value: string | undefined, max: number): string | undefined {
  const v = value?.trim();
  return v ? v.slice(0, max) : undefined;
}

function parseLead(payload: string): LeadDirective | undefined {
  const lead: LeadDirective = {};
  // Fields are classified by shape, so a model that reorders or skips a
  // field ("[[LEAD]] | 0501234567") still yields the right columns.
  for (const field of payload.split("|").map((f) => f.trim())) {
    if (!field) continue;
    if (!lead.email && EMAIL_RE.test(field)) {
      lead.email = field.toLowerCase();
    } else if (!lead.phone && normalizePhone(field)) {
      lead.phone = normalizePhone(field) ?? undefined;
    } else if (!lead.name && !/\d{3,}|@/.test(toAsciiDigits(field))) {
      lead.name = clip(field, 120);
    }
  }
  return lead.name || lead.phone || lead.email ? lead : undefined;
}

/** Offset (ms) of `timeZone` from UTC at `at`. */
function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second"),
  );
  return asUtc - at.getTime();
}

const pad = (n: number) => String(n).padStart(2, "0");

/** UTC offset of `timeZone` at `at` as "+03:00". */
export function zoneOffsetLabel(at: Date, timeZone: string): string {
  const minutes = Math.round(zoneOffsetMs(at, timeZone) / 60_000);
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

const ISO_WITH_ZONE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;
const ISO_LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * ISO-8601 to a UTC instant. A value without an offset is read as local time
 * in `timeZone`. Anything else (free text, impossible dates) is null.
 */
export function parseRequestedTime(raw: string, timeZone: string): Date | null {
  const value = toAsciiDigits(raw.trim());
  const zoned = ISO_WITH_ZONE.exec(value);
  const local = zoned ? null : ISO_LOCAL.exec(value);
  const m = zoned ?? local;
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map((n) => Number(n ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(wall);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d ||
    h > 23 ||
    mi > 59 ||
    s > 59
  ) {
    return null;
  }
  if (zoned) {
    const zone = zoned[7]!.toUpperCase();
    if (zone === "Z") return new Date(wall);
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    const offsetHours = Number(digits.slice(0, 2));
    const offsetMinutes = Number(digits.slice(2));
    const offsetMin = offsetHours * 60 + offsetMinutes;
    if (offsetMinutes > 59 || offsetMin > 14 * 60) return null;
    return new Date(wall - sign * offsetMin * 60_000);
  }
  try {
    // Two passes settle DST edges; a wall time that does not exist in the
    // zone (spring-forward gap) does not round-trip and is rejected.
    let utc = wall - zoneOffsetMs(new Date(wall), timeZone);
    utc = wall - zoneOffsetMs(new Date(utc), timeZone);
    return utc + zoneOffsetMs(new Date(utc), timeZone) === wall
      ? new Date(utc)
      : null;
  } catch {
    return null;
  }
}

function parseAppointment(
  payload: string,
  timeZone: string,
): AppointmentDirective | undefined {
  const fields = payload.split("|").map((f) => f.trim());
  let [service, when, text, notes] = fields;
  // Old grammar: service | YYYY-MM-DD | HH:mm
  if (
    when &&
    /^\d{4}-\d{2}-\d{2}$/.test(toAsciiDigits(when)) &&
    text &&
    /^\d{1,2}:\d{2}$/.test(toAsciiDigits(text))
  ) {
    when = `${when}T${toAsciiDigits(text).padStart(5, "0")}`;
    text = undefined;
  }
  const requestedAt = when ? parseRequestedTime(when, timeZone) : null;
  const requestedTimeText = clip(text, 200) ?? clip(when, 200);
  const appt: AppointmentDirective = {
    service: clip(service, 160),
    requestedAt,
    requestedTimeText,
    notes: clip(notes, 1000),
  };
  return appt.service || appt.requestedTimeText ? appt : undefined;
}

// ---------------------------------------------------------------------------
// Prompt examples (issue #201)
// ---------------------------------------------------------------------------

/**
 * Every example value the directive instructions show the model. They are
 * placeholder-shaped so a copied one can never pass for a real answer, and
 * the validator rejects any of them (and any `<...>` value) outright. One
 * list, used by the prompt builder and the validator.
 */
export const DIRECTIVE_EXAMPLES = {
  en: {
    name: "<name the customer wrote>",
    phone: "<phone the customer wrote>",
    email: "<email the customer wrote>",
    service: "<service the customer asked for>",
    timeText: "<the customer's own words for the time>",
    notes: "<notes>",
  },
  ar: {
    name: "<الاسم كما كتبه العميل>",
    phone: "<الرقم كما كتبه العميل>",
    email: "<الإيميل كما كتبه العميل>",
    service: "<الخدمة التي طلبها العميل>",
    timeText: "<كلام العميل نفسه عن الوقت>",
    notes: "<ملاحظات>",
  },
} as const;

const EXAMPLE_VALUES = new Set<string>(
  Object.values(DIRECTIVE_EXAMPLES).flatMap((set) =>
    Object.values(set).map((v) => v.toLowerCase()),
  ),
);

/** A copied prompt example or any `<placeholder>`-shaped value. */
export function isPromptExampleValue(value: string | undefined): boolean {
  const v = value?.trim().toLowerCase();
  if (!v) return false;
  return EXAMPLE_VALUES.has(v) || /[<>]/.test(v);
}

// ---------------------------------------------------------------------------
// Directive-only replies (issue #200)
// ---------------------------------------------------------------------------

/** Translated acknowledgements, resolved before the turn streams. */
export interface DirectiveAcknowledgements {
  lead: string;
  appointment: string;
  escalate: string;
  /** A directive fired but nothing it carried was usable. */
  generic: string;
  /** Prose promised a booked time with no appointment request (#208). */
  unconfirmedTime: string;
}

/**
 * Nothing a visitor can read. Rule: remove whitespace, format characters
 * (`\p{Cf}`: zero-width, bidi marks), control characters, and variation
 * selectors / combining marks that have NO base character before them; the
 * reply is blank when nothing, or only punctuation, is left. A keycap
 * sequence (`0-9#*` + optional U+FE0F + U+20E3, e.g. "#️⃣") or any
 * `\p{Extended_Pictographic}` ("👍") is always content.
 */
export function isBlankReply(text: string): boolean {
  if (/\p{Extended_Pictographic}|[0-9#*]️?⃣/u.test(text)) {
    return false;
  }
  const rest = text
    .replace(/[\s\p{Z}\p{Cf}\p{Cc}]+/gu, "")
    .replace(/(?<![\p{L}\p{N}\p{S}\p{M}])\p{M}+/gu, "");
  return /^\p{P}*$/u.test(rest);
}

/**
 * Parses the model's FINAL output: the visible text plus the directives in
 * it (the last of each kind wins). Only model output is ever passed here.
 */
export function parseDirectives(
  text: string,
  options: { timeZone: string },
): ParsedDirectives {
  const raw: RawDirective[] = [];
  const scanner = createScanner((d) => raw.push(d));
  const visible = scanner.feed(text) + scanner.flush();
  const result: ParsedDirectives = { visible };
  for (const { token, payload } of raw) {
    const kind = token.slice(2, -2);
    if (kind === "LEAD") {
      const lead = parseLead(payload);
      if (lead) result.lead = lead;
    } else if (kind === "APPT") {
      const appt = parseAppointment(payload, options.timeZone);
      if (appt) result.appointment = appt;
    } else if (kind === "SUGGEST") {
      result.followUps = payload;
    } else if (kind === "CLARIFY") {
      result.clarify = true;
    } else {
      const key = kind.split(":")[1] as EscalationReasonKey | undefined;
      result.escalate = {
        reason:
          key && ESCALATION_REASONS.includes(key) ? key : "CUSTOMER_REQUEST",
      };
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Time promises in prose (issue #208)
// ---------------------------------------------------------------------------

/*
 * Rule: a sentence PROMISES A BOOKED SLOT when, in that one sentence,
 *   1. it is not a question (does not end in "?" or "؟"),
 *   2. it carries no hedge (a request, pending, "will confirm", "طلب",
 *      "سيتم", "بيأكد", "هل", ...), and no condition ("if", "once",
 *      "could", "can be", "available", "إذا", ...) before the commitment:
 *      a courtesy clause after it ("... at 5pm if that works") is no hedge,
 *   3. it states a commitment ("booked", "is confirmed", "see you",
 *      "تم حجز", "حجزت لك", "موعدك مؤكد", "نشوفك", ...), and
 *   4. it names a time or day ("5pm", "16:00", "tomorrow", "Sunday",
 *      "الساعة", "بكرة", "الأحد", "٥ م", ...).
 * A bare "Booked!" / "Confirmed!" and common abbreviations ("Dr.") do not
 * end a sentence. Arabic-Indic digits count as digits. Appointments are only requests that
 * staff confirm, so such a sentence never reaches the visitor: the stream
 * holds each sentence until it ends and checks it before release.
 *
 * Line breaks (PR #457 review): a promise may span lines ("Your appointment
 * is confirmed:\n- Date: Sunday\n- Time: 5pm"). A line break ends a sentence
 * only when the line is complete (". ! ? ؟ …", trailing emoji or markdown
 * aside) and is not a commitment still waiting for its time. Otherwise the
 * sentence runs on: past a line that ends mid-sentence (a blank line ends
 * it), and past a ":" or a commitment ("Booked!", "Your appointment is
 * confirmed.") into its details, blank lines included. Such a sentence
 * promises a slot when any run of its lines meets the rule above.
 */

// Word edges that also work for Arabic (`\b` only knows ASCII letters).
const WORD_START = String.raw`(?<![\p{L}\p{M}])`;
const WORD_END = String.raw`(?![\p{L}\p{M}])`;

const QUESTION_END_RE = /[?؟]\s*$/u;

// Hedges anywhere in the sentence: the slot is not committed.
const HEDGE_RE = new RegExp(
  [
    String.raw`\b(?:request(?:ed|s)?|pending|unconfirmed|would you|do you|can i|shall i|should i)\b`,
    String.raw`\bnot(?: yet)? (?:booked|confirmed|reserved|scheduled|set)\b`,
    String.raw`\b(?:will|to|must|need to|needs to|has to|have to) (?:be )?confirm`,
    String.raw`\b(?:once|until|after|when|if)\b[^.!?]*\bconfirm`,
    "طلب",
    `${WORD_START}(?:سيتم|سوف|لم يتم|ما تم|هل|غير مؤكد)${WORD_END}`,
    "بيأكد|بيتأكد|سيؤكد|يؤكد|يأكد|نأكد|نؤكد|بانتظار التأكيد|بانتظار تأكيد|بعد التأكيد",
  ].join("|"),
  "iu",
);

// Conditions that hedge only when they come before the commitment
// ("Once the team confirms, see you at 4" vs "booked for 4 if that works").
const CONDITION_RE = new RegExp(
  [
    String.raw`\b(?:if|whether|could|available|until|once)\b`,
    String.raw`\b(?:can|may|might) be\b`,
    `${WORD_START}(?:إذا|اذا|لو|متاح|متاحة)${WORD_END}`,
  ].join("|"),
  "iu",
);

const WEEKDAYS = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";
const MONTHS =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const SLOT_NOUN = "appointment|booking|slot|reservation|visit|session";
// A sentence that is only a commitment word: "Booked!", "Great, confirmed!".
const BARE_COMMIT = String.raw`(?:(?:done|great|perfect|ok(?:ay)?|sure)[,!]?\s+)?(?:all\s+)?(?:booked|confirmed|reserved)`;

const COMMIT_RE = new RegExp(
  [
    String.raw`\b(?:i|we)(?:'ve| have)? (?:just |already )?(?:booked|reserved|scheduled|confirmed|locked in)\b`,
    String.raw`\b(?:you(?:'re| are| have been|'ve been)|it(?:'s| is| has been)|that(?:'s| is)|(?:appointment|booking|slot|reservation|visit|session|time)(?:'s| is| has been| was))(?: now| all| been)* (?:booked|confirmed|reserved|scheduled|set|locked in)\b`,
    String.raw`\b(?:booked|confirmed|reserved|scheduled)(?: you)? (?:for|on|at)\b`,
    String.raw`\b(?:${SLOT_NOUN})\b[^.!?;]{0,40}?\b(?:is|has been|was|are|have been)(?: now| all| been)* (?:booked|confirmed|reserved|scheduled|set|locked in)\b`,
    String.raw`\bbooked you\b`,
    // At the start of any line, after emoji or markdown ("✅ Booked!").
    String.raw`^[^\p{L}\p{N}]*${BARE_COMMIT}\b`,
    String.raw`\ball set for\b`,
    String.raw`\bsee you (?:on|at|tomorrow|today|tonight|this|next|then|${WEEKDAYS}|\d)`,
    String.raw`\bwe(?:'ll| will) (?:see|expect) you\b`,
    String.raw`\bexpecting you\b`,
    String.raw`\byou(?:'re| are) all set\b`,
    String.raw`${WORD_START}تم\s+(?:ال)?(?:حجز|تأكيد|تاكيد|تثبيت|جدولة)`,
    String.raw`${WORD_START}(?:حجزت|حجزنا|ثبتت|ثبتنا|أكدت|اكدت|أكدنا|اكدنا)\s*(?:لك|لكم)${WORD_END}`,
    String.raw`${WORD_START}(?:موعدك|حجزك)\s+(?:[\p{L}\p{M}\d]+\s+){0,6}(?:مؤكد|محجوز|مثبت|ثابت|جاهز)${WORD_END}`,
    String.raw`${WORD_START}(?:مؤكد|محجوز|مثبت)\s+(?:لك\s+)?(?:يوم|الساعة|الساعه|غدا|غدًا|غداً|بكرة|بكره|بكرا|اليوم|الليلة|في|على)${WORD_END}`,
    `${WORD_START}[وف]?(?:نشوفك|نراك|بانتظارك|ننتظرك|نستناك|نستقبلك)${WORD_END}`,
    "في انتظارك",
  ].join("|"),
  "imu",
);

const TIME_RE = new RegExp(
  [
    String.raw`\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)(?![a-z])`,
    String.raw`\b\d{1,2}:\d{2}\b`,
    String.raw`\b\d{4}-\d{2}-\d{2}\b`,
    String.raw`\b\d{1,2}/\d{1,2}\b`,
    String.raw`\b\d{1,2}(?:st|nd|rd|th)\b`,
    String.raw`\b\d{1,2}(?:st|nd|rd|th)? (?:of )?(?:${MONTHS})\b`,
    String.raw`\b(?:${MONTHS}) \d{1,2}\b`,
    String.raw`\b(?:today|tonight|tomorrow|noon|midnight|morning|afternoon|evening|${WEEKDAYS}|january|february|march|april|june|july|august|september|october|november|december|next week|o'clock)\b`,
    `${WORD_START}[وفب]?(?:الساعة|الساعه|ساعة|غدا|غدًا|غداً|بكرة|بكره|بكرا|اليوم|الليلة|الليله|الصبح|الصباح|الظهر|العصر|المغرب|المساء|مساء|مساءً|صباحا|صباحاً|الأحد|الاحد|الاثنين|الإثنين|الثلاثاء|الأربعاء|الاربعاء|الخميس|الجمعة|الجمعه|السبت)${WORD_END}`,
    String.raw`\d{1,2}(?::\d{2})?\s*(?:ص|م)${WORD_END}`,
  ].join("|"),
  "iu",
);

// A sentence ends at ". ! ? ؟ …" when the next one starts on the same line
// (a letter or digit after the space; emoji or markdown may come between),
// or at a line break that closes it (see `lineRunsOn`). Never after an
// abbreviation ("Dr. Ali") or a bare "Booked!" (whose time comes in the
// next sentence: "Booked! Sunday at 5pm.").
const SENTENCE_END_RE = /[.!?؟…]+(?=[^\S\n]+[^\p{L}\p{N}\n]*[\p{L}\p{N}])|\n/gu;
const ABBREVIATION_RE = /(?<![\p{L}\p{M}])(?:dr|mr|mrs|ms|st|prof|jr|sr)\.$/iu;
const BARE_COMMIT_RE = new RegExp(
  String.raw`^[^\p{L}\p{N}]*${BARE_COMMIT}[^\p{L}\p{N}]*$`,
  "iu",
);
// What a line ends with once trailing emoji, markdown and spaces are gone.
const LINE_TRAILER_RE = /[^\p{L}\p{M}\p{N}.!?؟…:：]+$/u;

/**
 * How a sentence goes on past the end of a line: "none" (the line closes
 * it), "line" (it ends mid-sentence: on into the next line, unless that is
 * blank) or "details" (after ":" or a commitment still waiting for its
 * time: on into the next line that is not blank).
 */
type RunOn = "none" | "line" | "details";

function lineRunsOn(sentence: string, line: string): RunOn {
  const end = line.replace(LINE_TRAILER_RE, "");
  if (/[:：]$/u.test(end)) return "details";
  if (!/[.!?؟…]$/u.test(end) || ABBREVIATION_RE.test(end)) return "line";
  const waitsForTime = [sentence, line].some(
    (s) => classifySentence(s) === "commitment",
  );
  return waitsForTime ? "details" : "none";
}

/** End offsets of the complete sentences of `text`. */
function sentenceEnds(text: string): number[] {
  const ends: number[] = [];
  let last = 0;
  let lineStart = 0;
  let runOn: RunOn = "none";
  const close = (end: number) => {
    ends.push(end);
    last = end;
    runOn = "none";
  };
  for (const m of text.matchAll(SENTENCE_END_RE)) {
    const end = m.index + m[0].length;
    if (m[0] !== "\n") {
      const sentence = text.slice(last, end);
      if (ABBREVIATION_RE.test(sentence) || BARE_COMMIT_RE.test(sentence)) {
        continue;
      }
      close(end);
      continue;
    }
    const line = text.slice(Math.max(last, lineStart), m.index);
    lineStart = end;
    // A blank line, or one of only emoji or markdown ("---", "🎉").
    if (!/[\p{L}\p{N}]/u.test(line)) {
      if (runOn !== "details") close(end);
      continue;
    }
    runOn = lineRunsOn(text.slice(last, m.index), line);
    if (runOn === "none") close(end);
  }
  return ends;
}

/** The text split into sentences (each keeps its end punctuation). */
function sentences(text: string): string[] {
  const out: string[] = [];
  let last = 0;
  for (const end of sentenceEnds(text)) {
    out.push(text.slice(last, end));
    last = end;
  }
  out.push(text.slice(last));
  return out.filter((s) => s.trim());
}

/**
 * Rules 1-4 on one sentence: "promise" (all four), "commitment" (1-3, no
 * time yet) or null.
 */
function classifySentence(sentence: string): "promise" | "commitment" | null {
  const s = toAsciiDigits(sentence)
    .replace(/[‘’]/g, "'")
    .trim();
  if (QUESTION_END_RE.test(s) || HEDGE_RE.test(s)) return null;
  const commit = COMMIT_RE.exec(s);
  if (!commit || CONDITION_RE.test(s.slice(0, commit.index))) return null;
  return TIME_RE.test(s) ? "promise" : "commitment";
}

/** One sentence that states or promises a booked/confirmed time. */
function isTimePromise(sentence: string): boolean {
  const lines = sentence.split("\n");
  for (let from = 0; from < lines.length; from++) {
    for (let to = from + 1; to <= lines.length; to++) {
      const run = lines.slice(from, to).join("\n");
      if (classifySentence(run) === "promise") return true;
    }
  }
  return false;
}

/** Any sentence of `text` promises a booked/confirmed slot (rule above). */
export function promisesBookedSlot(text: string): boolean {
  return sentences(text).some(isTimePromise);
}

/**
 * Length of the leading part of `text` made of complete sentences: what a
 * stream may check and release now. The rest waits for its sentence end.
 */
export function completeSentencesLength(text: string): number {
  return sentenceEnds(text).at(-1) ?? 0;
}
