"use client";

import { useSelectedLayoutSegments } from "next/navigation";
import { preload } from "react-dom";

type Weight = "regular" | "medium" | "bold";

const EVERY_WEIGHT: readonly Weight[] = ["regular", "medium", "bold"];

/**
 * Parts of the site that show what people wrote, so Arabic on an English page
 * too: customer names, questions, workspace names. The public pages are left
 * out, because nothing on them would use the files.
 */
const ENGLISH_PARTS: Readonly<Record<string, readonly Weight[]>> = {
  admin: EVERY_WEIGHT,
  chat: EVERY_WEIGHT,
  dashboard: EVERY_WEIGHT,
  demo: EVERY_WEIGHT,
  help: EVERY_WEIGHT,
  // A typed name, and the workspace name on an invitation.
  auth: ["regular", "medium"],
};

interface ArabicFontPreloadProps {
  readonly locale: string;
  readonly fonts: Readonly<Record<Weight, string>>;
}

/**
 * On the public Arabic pages the medium weight draws only what comes after the
 * scripts: the consent card, menus and forms. It gives way to the styles, the
 * first picture and the regular weight.
 *
 * So does the bold on the home page, the heaviest one to open. It is still
 * there for the first paint at 4 Mbit/s and up, and on a slower first visit it
 * came too late at any priority.
 */
const isForLater = (
  weight: Weight,
  locale: string,
  [part, page]: readonly string[],
) =>
  locale === "ar" &&
  part === "(marketing)" &&
  (weight === "medium" || (weight === "bold" && page === undefined));

/**
 * The Arabic faces are `font-display: optional`: one that is not there when
 * the first Arabic word is drawn stays away until the next page load.
 */
export function ArabicFontPreload({ locale, fonts }: ArabicFontPreloadProps) {
  const segments = useSelectedLayoutSegments();
  const weights =
    locale === "ar" ? EVERY_WEIGHT : (ENGLISH_PARTS[segments[0] ?? ""] ?? []);
  for (const weight of weights) {
    preload(fonts[weight], {
      as: "font",
      type: "font/woff2",
      crossOrigin: "anonymous",
      ...(isForLater(weight, locale, segments) && { fetchPriority: "low" }),
    });
  }
  return null;
}
