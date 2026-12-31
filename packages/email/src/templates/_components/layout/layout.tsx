import {
  Body,
  Container,
  Head,
  Html,
  pixelBasedPreset,
  Preview,
  Section,
  Tailwind,
} from "react-email";

import { getLanguageDirection } from "@workspace/i18n";
import { getTranslation } from "@workspace/i18n/server";

import { Footer } from "./footer";
import { Header } from "./header";
import { baseStyles, colors, darkStyles, FONTS, typography } from "./theme";

import type { PropsWithChildren } from "react";

interface LayoutProps {
  /** Where the logo and footer links live. None: an unbranded email. */
  readonly origin?: string | null;
  readonly locale?: string;
  /** The line an inbox shows after the subject. */
  readonly preview: string;
}

// Async so the footer copy is translated before <Tailwind>, which walks its
// children synchronously and cannot await components.
export const Layout = async ({
  children,
  origin,
  locale: passedLocale,
  preview,
}: PropsWithChildren<LayoutProps>) => {
  const { t, i18n } = await getTranslation({
    locale: passedLocale,
    ns: "common",
  });
  // The resolved language, so the direction, logo and links follow the same
  // fallback as the translated content.
  const locale = i18n.language;
  const dir = getLanguageDirection(locale);
  const name = t("wordmark");

  return (
    <Html lang={locale} dir={dir}>
      <Tailwind
        config={{
          presets: [pixelBasedPreset],
          theme: { extend: { colors, ...typography[dir] } },
        }}
      >
        <Head>
          <meta name="color-scheme" content="light dark" />
          <meta name="supported-color-schemes" content="light dark" />
          {/* Two blocks: a client that rejects one still reads the other. */}
          <style dangerouslySetInnerHTML={{ __html: baseStyles }} />
          <style dangerouslySetInnerHTML={{ __html: darkStyles }} />
        </Head>
        <Body lang={locale} dir={dir} className="e-page bg-muted m-0 p-0">
          <Preview>{preview}</Preview>
          <Section className="e-page bg-muted px-2 py-6">
            <Container
              className="e-card bg-card text-card-foreground border-border rounded-xl border border-solid p-8"
              tdClassName="e-pad"
            >
              {/* Webmail drops <html> and <body>: the card has its own
                    direction and font. */}
              <div
                lang={locale}
                dir={dir}
                style={{
                  textAlign: dir === "rtl" ? "right" : "left",
                  fontFamily: FONTS,
                  // Not `overflow-wrap`: in a table a long word pushes out.
                  wordBreak: "break-word",
                }}
              >
                {origin && (
                  <Header origin={origin} locale={locale} name={name} />
                )}
                {children}
                {origin && (
                  <Footer
                    origin={origin}
                    locale={locale}
                    name={name}
                    tagline={t("lifecycleEmail.footer.tagline")}
                    supportLabel={t("lifecycleEmail.footer.support")}
                    helpLabel={t("lifecycleEmail.footer.help")}
                  />
                )}
              </div>
            </Container>
          </Section>
        </Body>
      </Tailwind>
    </Html>
  );
};
