import localFont from "next/font/local";
import { preload } from "react-dom";

import { getLanguageDirection } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { appConfig } from "~/config/app";

import { ArabicFontPreload } from "./arabic-font-preload";

// The --font-sans stack in assets/styles/globals.css orders the faces, and
// declares the Arabic ones. Same files as there: the URL is the same.
const ARABIC_FONTS = {
  regular: new URL(
    "../../../assets/fonts/IBMPlexSansArabic-Regular.woff2",
    import.meta.url,
  ).toString(),
  medium: new URL(
    "../../../assets/fonts/IBMPlexSansArabic-Medium.woff2",
    import.meta.url,
  ).toString(),
  bold: new URL(
    "../../../assets/fonts/IBMPlexSansArabic-Bold.woff2",
    import.meta.url,
  ).toString(),
};

// Every font file is in the project: a build or a dev server that cannot reach
// Google Fonts would draw the whole site in Arial.

// Latin text, every number and the headings. Variable: one file. Preloaded and
// `optional`: it is there for the first paint, and never swaps in late. The
// letters outside this range (ş, ğ, ł) are the second "Geist" in globals.css.
const Geist = localFont({
  src: "../../../assets/fonts/Geist-Latin.woff2",
  weight: "100 900",
  display: "optional",
  variable: "--font-latin",
  declarations: [
    { prop: "font-family", value: "Geist" },
    {
      prop: "unicode-range",
      value:
        "U+??, U+131, U+152-153, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+304, U+308, U+329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});

const mono = localFont({
  src: "../../../assets/fonts/SourceCodePro-Medium.woff2",
  weight: "500",
  display: "swap",
  variable: "--font-mono",
  preload: false,
});

/**
 * The body text of every Arabic page. Call it on the server before anything is
 * awaited: it then goes out with the page's first bytes, ahead of the other
 * weights, and is there for the first paint.
 */
export const preloadBodyFont = (locale: string) => {
  if (locale !== "ar") return;
  preload(ARABIC_FONTS.regular, {
    as: "font",
    type: "font/woff2",
    crossOrigin: "anonymous",
  });
};

interface BaseLayoutProps {
  readonly locale: string;
  readonly children: React.ReactNode;
}

export const BaseLayout = ({ children, locale }: BaseLayoutProps) => {
  return (
    <html
      lang={locale}
      dir={getLanguageDirection(locale)}
      className={cn(Geist.variable, mono.variable)}
      data-scroll-behavior="smooth"
      data-theme={appConfig.theme.color}
      suppressHydrationWarning
    >
      <body
        suppressHydrationWarning
        className="bg-background text-foreground flex min-h-screen flex-col font-sans antialiased"
      >
        <ArabicFontPreload locale={locale} fonts={ARABIC_FONTS} />
        {children}
      </body>
    </html>
  );
};
