/**
 * The host of a website address, as its owner writes it. The browser stores
 * an Arabic domain as `xn--...`; nobody recognises their own site in that.
 */
export function siteHost(url: string): string {
  return new URL(url).hostname
    .split(".")
    .map((label) =>
      label.startsWith("xn--") ? decodeLabel(label.slice(4)) : label,
    )
    .join(".");
}

/** Many businesses share these hosts: the address does not name one of them. */
const SHARED_HOSTS = [
  "salla.sa",
  "salla.com",
  "zid.sa",
  "zid.store",
  "matjrah.com",
  "myshopify.com",
  "wordpress.com",
  "blogspot.com",
  "wixsite.com",
  "weebly.com",
  "webflow.io",
  "squarespace.com",
  "carrd.co",
  "notion.site",
  "github.io",
  "vercel.app",
  "netlify.app",
  "google.com",
  "business.site",
  "linktr.ee",
  "instagram.com",
  "facebook.com",
  "tiktok.com",
  "snapchat.com",
  "x.com",
  "wa.me",
] as const;

export const isSharedHost = (host: string): boolean =>
  SHARED_HOSTS.some((shared) => host === shared || host.endsWith(`.${shared}`));

/** "com" in rosecorner.com.sa is part of the ending, not the name. */
const SECOND_LEVEL = new Set([
  "com",
  "net",
  "org",
  "gov",
  "edu",
  "co",
  "ac",
  "sch",
  "med",
  "pub",
]);

/** What is left of a host without `www.` and its ending. */
export function ownLabels(host: string): string[] {
  const labels = host.replace(/^www\./, "").split(".");
  const last = labels.pop() ?? "";
  const beforeLast = labels.at(-1) ?? "";
  if (labels.length > 1 && last.length === 2 && SECOND_LEVEL.has(beforeLast)) {
    labels.pop();
  }
  return labels;
}

/**
 * The same website with `www.`, or without it: visitors arrive at either. A
 * part of a site (`shop.example.com`) and a shared host have no such twin.
 */
export function wwwTwin(host: string): string | null {
  if (ownLabels(host).length !== 1 || isSharedHost(host)) return null;
  return host.startsWith("www.") ? host.slice(4) : `www.${host}`;
}

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;

/** RFC 3492, decoding only. A label that does not decode stays as it is. */
function decodeLabel(encoded: string): string {
  const split = encoded.lastIndexOf("-");
  const output = split > 0 ? Array.from(encoded.slice(0, split)) : [];
  const digits = Array.from(encoded.slice(split + 1));
  let codePoint = 128;
  let bias = 72;
  let index = 0;

  while (digits.length > 0) {
    const start = index;
    let weight = 1;
    for (let k = BASE; ; k += BASE) {
      const digit = digitOf(digits.shift());
      if (digit === null) return `xn--${encoded}`;
      index += digit * weight;
      const threshold = Math.min(Math.max(k - bias, T_MIN), T_MAX);
      if (digit < threshold) break;
      weight *= BASE - threshold;
    }
    const length = output.length + 1;
    bias = adapt(index - start, length, start === 0);
    codePoint += Math.floor(index / length);
    index %= length;
    if (codePoint > 0x10ffff) return `xn--${encoded}`;
    output.splice(index, 0, String.fromCodePoint(codePoint));
    index += 1;
  }
  return output.join("");
}

function digitOf(character: string | undefined): number | null {
  if (character === undefined) return null;
  if (/[a-z]/.test(character)) return character.charCodeAt(0) - 97;
  if (/\d/.test(character)) return Number(character) + 26;
  return null;
}

function adapt(delta: number, length: number, isFirst: boolean): number {
  let rest = Math.floor(delta / (isFirst ? 700 : 2));
  rest += Math.floor(rest / length);
  let k = 0;
  while (rest > ((BASE - T_MIN) * T_MAX) / 2) {
    rest = Math.floor(rest / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * rest) / (rest + 38));
}
