/** `YYYY-MM-DD` in the person's own time zone. */
const toIsoDay = (date: Date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");

/** The start of that day as a timestamp, or undefined for no day. */
export function fromIsoDay(day: string) {
  if (!day) return undefined;
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(year, month - 1, date).getTime();
}

/** A table keeps numbers; the address bar gives them back as texts. */
function toDate(value: unknown) {
  if (value === undefined || value === null || value === "") return undefined;
  const date = new Date(Number(value));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** The two ends of a stored date filter, for the date picker. */
export function toDayRange(value: unknown) {
  const [from, to] = Array.isArray(value) ? value.map(toDate) : [];
  return { from: from ? toIsoDay(from) : "", to: to ? toIsoDay(to) : "" };
}

/** The two ends of a stored number filter. */
export function toNumberRange(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 2) return undefined;
  const [from, to] = value.map(Number);
  if (from === undefined || to === undefined) return undefined;
  return Number.isNaN(from) || Number.isNaN(to) ? undefined : [from, to];
}

/** What a date or number filter says on its chip: "1 – 5". */
export function filterText(
  value: unknown,
  variant: string | undefined,
  locale: string,
) {
  if (variant === "range") return toNumberRange(value)?.join(" – ") ?? "";
  const format = new Intl.DateTimeFormat(`${locale}-u-nu-latn-ca-gregory`, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const days = Array.isArray(value) ? value.map(toDate) : [];
  return days.flatMap((day) => (day ? [format.format(day)] : [])).join(" – ");
}

/** The search text; the address bar may give it back as a list of one. */
export function toText(value: unknown): string {
  if (Array.isArray(value)) return toText(value[0]);
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "";
}
