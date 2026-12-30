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

/** "30 Dec", with the year only when it is not this one. */
export function formatDay(
  value: string,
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
