import { Geist, Source_Code_Pro } from "next/font/google";

import { getLanguageDirection } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { appConfig } from "~/config/app";

// The --font-sans stack in assets/styles/globals.css orders the faces, and
// declares the Arabic ones. Same files as there: the URL is the same.
const ARABIC_FONTS = [
  new URL(
    "../../../assets/fonts/IBMPlexSansArabic-Regular.woff2",
    import.meta.url,
  ),
  new URL(
    "../../../assets/fonts/IBMPlexSansArabic-Medium.woff2",
    import.meta.url,
  ),
  new URL(
    "../../../assets/fonts/IBMPlexSansArabic-Bold.woff2",
    import.meta.url,
  ),
].map(String);

// Latin text, every number and the headings. Variable: one file. Preloaded and
// `optional`: it is there for the first paint, and never swaps in late.
const latin = Geist({
  subsets: ["latin"],
  display: "optional",
  variable: "--font-latin",
});

const mono = Source_Code_Pro({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-mono",
  weight: "500",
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
      className={cn(latin.variable, mono.variable)}
      data-scroll-behavior="smooth"
      data-theme={appConfig.theme.color}
      suppressHydrationWarning
    >
      <body
        suppressHydrationWarning
        className="bg-background text-foreground flex min-h-screen flex-col font-sans antialiased"
      >
        {locale === "ar" &&
          ARABIC_FONTS.map((href) => (
            <link
              key={href}
              rel="preload"
              href={href}
              as="font"
              type="font/woff2"
              crossOrigin="anonymous"
            />
          ))}
        {children}
      </body>
    </html>
  );
};
