import localFont from "next/font/local";
import { preload } from "react-dom";

/**
 * Alan Sans draws the headlines of the home page. `optional`, like the other
 * faces: it is preloaded for the first paint and never swaps in late.
 */
export const alanSans = localFont({
  src: "../../../assets/fonts/AlanSans-Latin.woff2",
  weight: "500",
  display: "optional",
  adjustFontFallback: false,
  variable: "--font-alan",
  declarations: [
    { prop: "font-family", value: "Alan Sans" },
    {
      prop: "unicode-range",
      value:
        "U+??, U+131, U+152-153, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+304, U+308, U+329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});

const ARABIC = new URL(
  "../../../assets/fonts/AlanSans-Arabic.woff2",
  import.meta.url,
).toString();

/** The Arabic letters (declared in `home.module.css`), on Arabic pages only. */
export const preloadHeadlineFont = (locale: string) => {
  if (locale !== "ar") return;
  preload(ARABIC, {
    as: "font",
    type: "font/woff2",
    crossOrigin: "anonymous",
  });
};
