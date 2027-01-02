import { preload } from "react-dom";

const LATIN = new URL(
  "../../../assets/fonts/AlanSans-Latin.woff2",
  import.meta.url,
).toString();

const ARABIC = new URL(
  "../../../assets/fonts/AlanSans-Arabic.woff2",
  import.meta.url,
).toString();

const FONT = {
  as: "font",
  type: "font/woff2",
  crossOrigin: "anonymous",
} as const;

/**
 * Alan Sans draws the headlines (declared in `site.module.css`). An Arabic
 * headline takes only its spaces and numbers from the Latin file, so there
 * that file gives way to the first picture and the text.
 */
export const preloadHeadlineFont = (locale: string) => {
  if (locale === "ar") {
    preload(ARABIC, FONT);
    preload(LATIN, { ...FONT, fetchPriority: "low" });
    return;
  }
  preload(LATIN, FONT);
};
