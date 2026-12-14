import {
  Alexandria,
  IBM_Plex_Mono,
  IBM_Plex_Sans_Arabic,
  Inter,
} from "next/font/google";

import { getLanguageDirection } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { appConfig } from "~/config/app";

// The --font-sans stack in assets/styles/globals.css orders these per locale.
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

const inter = Inter({
  subsets: ["latin"],
  display: "optional",
  variable: "--font-inter",
  // Next still emits the "Inter Fallback" face (local Arial, which has Arabic
  // glyphs); globals.css names Plex ahead of it, so it cannot draw Arabic.
  adjustFontFallback: false,
  preload: false,
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-mono",
  weight: ["400", "500"],
  preload: false,
});

// Display face for headings (brand, #60; Mirsal, #271): Alexandria, a heavy
// geometric Arabic and Latin face (SIL OFL 1.1), self-hosted by next/font.
// Variable, so one file covers the 700-800 headings. `optional`, not
// `swap`: a late swap re-wraps the large hero heading and shifts the page
// (CLS 0.18 on a throttled phone). If the face is not there within the block
// period, the heading stays in Plex/Inter for that view.
const display = Alexandria({
  subsets: ["arabic", "latin"],
  variable: "--font-display",
  display: "optional",
  adjustFontFallback: false,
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
        inter.variable,
        mono.variable,
        display.variable,
      )}
      data-scroll-behavior="smooth"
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
