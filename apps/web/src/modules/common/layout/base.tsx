import {
  Albert_Sans,
  Commissioner,
  Geist,
  IBM_Plex_Sans_Arabic,
  Source_Code_Pro,
} from "next/font/google";

import { getLanguageDirection } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { appConfig } from "~/config/app";

// The --font-sans stack in assets/styles/globals.css orders these.
// Body faces are `optional` like the display face below (#97): a late
// `swap` re-wraps the Arabic hero copy on a throttled phone (CLS 0.24 on
// /ar). Within the block period they draw as usual; on a slow first view the
// page keeps the fallback for that view and has the face cached after.
const arabic = IBM_Plex_Sans_Arabic({
  subsets: ["arabic", "latin"],
  display: "optional",
  variable: "--font-arabic",
  weight: ["400", "500", "600", "700"],
  preload: false,
});

const latin = Commissioner({
  subsets: ["latin"],
  display: "optional",
  variable: "--font-latin",
  // Next still emits the "Commissioner Fallback" face (local Arial, which has
  // Arabic glyphs); globals.css names Plex ahead of it, so it cannot draw Arabic.
  adjustFontFallback: false,
  preload: false,
});

const mono = Source_Code_Pro({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-mono",
  weight: "500",
  preload: false,
});

// Display face for headings (design system, #271/#873): Albert Sans, Latin
// only (SIL OFL 1.1), self-hosted by next/font. Variable, so one file covers
// the 500 and 600 headings; Arabic headings fall through to Plex. `optional`, not
// `swap`: a late swap re-wraps the large hero heading and shifts the page
// (CLS 0.18 on a throttled phone). If the face is not there within the block
// period, the heading stays in Plex/Commissioner for that view.
const display = Albert_Sans({
  subsets: ["latin"],
  variable: "--font-display",
  display: "optional",
  adjustFontFallback: false,
  preload: false,
});

const geist = Geist({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-geist",
  preload: false,
});

interface BaseLayoutProps {
  readonly locale: string;
  readonly children: React.ReactNode;
}

export const BaseLayout = ({ children, locale }: BaseLayoutProps) => {
  return (
    <html
      lang={locale}
      dir={getLanguageDirection(locale)}
      className={cn(
        arabic.variable,
        latin.variable,
        mono.variable,
        display.variable,
        geist.variable,
      )}
      data-scroll-behavior="smooth"
      data-look={process.env.RD_LOOK ?? "day"}
      data-theme={appConfig.theme.color}
      suppressHydrationWarning
    >
      <body
        suppressHydrationWarning
        className="bg-background text-foreground flex min-h-screen flex-col font-sans antialiased"
      >
        {children}
      </body>
    </html>
  );
};
