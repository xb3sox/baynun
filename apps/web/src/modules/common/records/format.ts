/**
 * How dates, time zones and phone numbers look on every screen. Dates go
 * through `Intl` with the active UI language, like the rest of the app.
 */

function isValidTimeZone(timeZone: string): boolean {
  try {
    return (
      Intl.DateTimeFormat("en", { timeZone }).resolvedOptions().timeZone !== ""
    );
  } catch {
    return false;
  }
}

/** "Tue, 3 Dec, 4:30 PM" in the UI language, optionally in a given zone. */
export function formatDateTime(
  value: string | Date,
  locale: string,
  timeZone?: string,
): string {
  return new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone && isValidTimeZone(timeZone) ? { timeZone } : {}),
  }).format(new Date(value));
}

export interface DateTileParts {
  day: string;
  month: string;
  weekday: string;
  time: string;
}

/**
 * The pieces of a slot for a compact row (#289): the day and month for the
 * date tile, the weekday and time for the line beside it, all in `timeZone`.
 */
export function dateTileParts(
  value: string | Date,
  locale: string,
  timeZone?: string,
): DateTileParts {
  const date = new Date(value);
  const zone = timeZone && isValidTimeZone(timeZone) ? { timeZone } : {};
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, {
      numberingSystem: "latn",
      ...options,
      ...zone,
    }).format(date);
  return {
    day: part({ day: "numeric" }),
    month: part({ month: "short" }),
    weekday: part({ weekday: "short" }),
    time: part({ hour: "numeric", minute: "2-digit" }),
  };
}

/** "3 Dec 2026" in the UI language. */
export function formatDate(value: string | Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(value));
}

/** "30 Dec", with the year only when it is not this one. */
export function formatDay(
  value: string | Date,
  locale: string,
  now: Date = new Date(),
): string {
  const date = new Date(value);
  return new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

/** IANA zone ids this browser knows, always including the current one. */
export function timeZoneIds(current: string): string[] {
  const zones = Intl.supportedValuesOf("timeZone");
  return zones.includes(current) ? zones : [current, ...zones];
}

/**
 * Arabic names of the cities that IANA zone ids are named after (CLDR
 * exemplar cities), for the Arab world and the zones Gulf businesses use most.
 * Other zones fall back to the city in the id, in Latin script.
 */
const AR_ZONE_CITIES: Readonly<Record<string, string>> = {
  "Africa/Algiers": "الجزائر",
  "Africa/Cairo": "القاهرة",
  "Africa/Casablanca": "الدار البيضاء",
  "Africa/Djibouti": "جيبوتي",
  "Africa/Khartoum": "الخرطوم",
  "Africa/Mogadishu": "مقديشو",
  "Africa/Nouakchott": "نواكشوط",
  "Africa/Tripoli": "طرابلس",
  "Africa/Tunis": "تونس",
  "America/Chicago": "شيكاغو",
  "America/Los_Angeles": "لوس أنجلوس",
  "America/New_York": "نيويورك",
  "America/Toronto": "تورونتو",
  "Asia/Aden": "عدن",
  "Asia/Amman": "عمّان",
  "Asia/Baghdad": "بغداد",
  "Asia/Bahrain": "البحرين",
  "Asia/Beirut": "بيروت",
  "Asia/Damascus": "دمشق",
  "Asia/Dhaka": "دكا",
  "Asia/Dubai": "دبي",
  "Asia/Gaza": "غزة",
  "Asia/Hebron": "الخليل",
  "Asia/Istanbul": "إسطنبول",
  "Asia/Jakarta": "جاكرتا",
  "Asia/Jerusalem": "القدس",
  "Asia/Karachi": "كراتشي",
  "Asia/Kolkata": "كولكاتا",
  "Asia/Kuala_Lumpur": "كوالا لمبور",
  "Asia/Kuwait": "الكويت",
  "Asia/Manila": "مانيلا",
  "Asia/Muscat": "مسقط",
  "Asia/Qatar": "قطر",
  "Asia/Riyadh": "الرياض",
  "Asia/Shanghai": "شنغهاي",
  "Asia/Singapore": "سنغافورة",
  "Asia/Tehran": "طهران",
  "Asia/Tokyo": "طوكيو",
  "Australia/Sydney": "سيدني",
  "Europe/Berlin": "برلين",
  "Europe/Istanbul": "إسطنبول",
  "Europe/London": "لندن",
  "Europe/Madrid": "مدريد",
  "Europe/Moscow": "موسكو",
  "Europe/Paris": "باريس",
  "Europe/Rome": "روما",
  "Indian/Comoro": "جزر القمر",
};

/** "Riyadh" / "الرياض": the city a zone id names, in the UI language. */
export function timeZoneCity(timeZone: string, locale: string): string {
  const localized = locale.startsWith("ar")
    ? AR_ZONE_CITIES[timeZone]
    : undefined;
  if (localized) return localized;
  const city = timeZone.split("/").pop() ?? timeZone;
  return city.replaceAll("_", " ");
}

/**
 * "Riyadh (Arabia Standard Time)" / "الرياض (التوقيت العربي الرسمي)": the
 * localized city, then the zone's localized name; the id when unknown. The
 * raw id is not shown (#292).
 */
export function timeZoneLabel(
  timeZone: string,
  locale: string,
  at: Date = new Date(),
): string {
  if (!isValidTimeZone(timeZone)) return timeZone;
  const name = new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    timeZone,
    timeZoneName: "long",
  })
    .formatToParts(at)
    .find((part) => part.type === "timeZoneName")?.value;
  const city = timeZoneCity(timeZone, locale);
  // A Latin city inside Arabic text is isolated so the line keeps its order.
  const cityText =
    locale.startsWith("ar") && /[A-Za-z]/.test(city) ? isolate(city) : city;
  if (!name || timeZone === "UTC") return name ?? cityText;
  return `${cityText} (${name})`;
}

interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function wallTimeIn(ts: number, timeZone: string): WallTime {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(new Date(ts));
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

const pad = (n: number, length = 2) => String(n).padStart(length, "0");

/** The value a `datetime-local` input shows for this instant in the zone. */
export function toZonedInputValue(value: string | Date, timeZone: string) {
  const w = wallTimeIn(new Date(value).getTime(), timeZone);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`;
}

/**
 * Splits a `YYYY-MM-DDTHH:mm` wall time into the values of a date picker
 * (`YYYY-MM-DD`) and a time input (`HH:mm`), so no native `mm/dd/yyyy`
 * field is needed (#287).
 */
export function splitInputValue(value: string): { date: string; time: string } {
  const [date = "", time = ""] = value.split("T");
  return { date, time };
}

/** Joins a picked date and time back into a wall time; empty until both are set. */
export function joinInputValue(date: string, time: string): string {
  return date && time ? `${date}T${time}` : "";
}

const DAY_MS = 24 * 60 * 60 * 1000;
const INPUT_VALUE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * Reads a `datetime-local` value as wall-clock time in `timeZone` and returns
 * the matching ISO instant (UTC). Null when the value is empty or invalid, or
 * when that wall time does not exist in the zone (a daylight-saving gap). A
 * wall time that happens twice resolves to the first occurrence.
 */
export function fromZonedInputValue(
  value: string,
  timeZone: string,
): string | null {
  const match = INPUT_VALUE.exec(value);
  if (!match || !isValidTimeZone(timeZone)) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (ts: number) => {
    const w = wallTimeIn(ts, timeZone);
    return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - ts;
  };
  // The wall time can map to two instants (clocks go back) or none (clocks
  // jump forward). Try the offsets either side of it, keep the instants that
  // really show this wall time, and take the earlier one. None: it does not
  // exist in this zone.
  const candidates = [
    asUtc - offsetAt(asUtc - DAY_MS),
    asUtc - offsetAt(asUtc + DAY_MS),
  ].filter((ts) => toZonedInputValue(new Date(ts), timeZone) === value);
  const earliest = Math.min(...candidates);
  return Number.isFinite(earliest) ? new Date(earliest).toISOString() : null;
}

function parseDay(value: string, addDays: number): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]) + addDays,
  );
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Turns the two `YYYY-MM-DD` filter inputs into the API's `from` (inclusive)
 * and `to` (exclusive) instants in the browser's time zone, so picking the
 * same day twice shows that whole day.
 */
export function dayRangeToIso(
  from: string,
  to: string,
): { from?: string; to?: string } {
  const result: { from?: string; to?: string } = {};
  const start = parseDay(from, 0);
  const end = parseDay(to, 1);
  if (start) result.from = start;
  if (end) result.to = end;
  return result;
}

/**
 * Wraps visitor-written text in Unicode isolates so Arabic inside an English
 * sentence (or the reverse) cannot reorder the punctuation around it.
 */
export function isolate(text: string): string {
  return `⁨${text}⁩`;
}

/**
 * How the national part of a number is grouped, by country code and length:
 * the Gulf, Egypt and Jordan. Only shapes we are sure of are here.
 */
const PHONE_SHAPES: Readonly<Record<string, readonly (readonly number[])[]>> = {
  "20": [[2, 4, 4]],
  "962": [[1, 4, 4]],
  "965": [[4, 4]],
  "966": [[2, 3, 4]],
  "968": [[4, 4]],
  "971": [
    [2, 3, 4],
    [1, 3, 4],
  ],
  "973": [[4, 4]],
  "974": [[4, 4]],
};

/**
 * "+966 50 000 0014": a stored number in groups people can read and compare.
 * A number of any other shape stays as it is. For the eye only: copy, search
 * and links use the stored one.
 */
export function formatPhone(phone: string): string {
  if (!/^\+\d+$/.test(phone)) return phone;
  const code = Object.keys(PHONE_SHAPES).find((key) =>
    phone.startsWith(`+${key}`),
  );
  if (!code) return phone;
  const rest = phone.slice(code.length + 1);
  const shape = PHONE_SHAPES[code]?.find(
    (sizes) => sizes.reduce((sum, size) => sum + size, 0) === rest.length,
  );
  if (!shape) return phone;
  let at = 0;
  const groups = shape.map((size) => rest.slice(at, (at += size)));
  return [`+${code}`, ...groups].join(" ");
}
