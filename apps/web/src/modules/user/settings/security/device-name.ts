/**
 * "Chrome on Windows" from a browser's own description of itself. Order
 * matters: Edge, Opera and Samsung Internet also say "Chrome", and every
 * browser on an iPhone also says "Safari".
 */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:Edg|EdgA|EdgiOS|Edge)\//, "Edge"],
  [/\b(?:OPR|OPT|Opera)\b/, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\b(?:Firefox|FxiOS)\//, "Firefox"],
  [/\b(?:Chrome|CriOS|Chromium|HeadlessChrome)\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\//, "Safari"],
];

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bAndroid\b/, "Android"],
  [/\bWindows\b/i, "Windows"],
  // An iPad asks for desktop pages as a Mac and cannot be told apart.
  [/\bMacintosh\b|\bMac OS X\b/, "macOS"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bLinux\b/i, "Linux"],
];

const nameIn = (
  names: readonly (readonly [RegExp, string])[],
  userAgent: string,
) => names.find(([pattern]) => pattern.test(userAgent))?.[1] ?? null;

export interface DeviceName {
  /** Null when the browser is not one we know by name. */
  browser: string | null;
  system: string | null;
}

export function deviceName(userAgent: string | null | undefined): DeviceName {
  if (!userAgent) return { browser: null, system: null };
  return {
    browser: nameIn(BROWSERS, userAgent),
    system: nameIn(SYSTEMS, userAgent),
  };
}

/** A phone or tablet gets a phone icon, everything else a computer. */
export const isHandheld = ({ system }: DeviceName) =>
  system === "iPhone" || system === "iPad" || system === "Android";
