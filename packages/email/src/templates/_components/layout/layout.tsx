import {
  Body,
  Container,
  Font,
  Head,
  Html,
  Preview,
  Section,
  Tailwind,
} from "react-email";

import { getLanguageDirection } from "@workspace/i18n";
import { getTranslation } from "@workspace/i18n/server";

import { Footer } from "./footer";
import { Header } from "./header";
import { colors, darkStyles } from "./theme";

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
      <Tailwind config={{ theme: { extend: { colors } } }}>
        <Head>
          <meta name="color-scheme" content="light dark" />
          <meta name="supported-color-schemes" content="light dark" />
          <Font
            fontFamily="Segoe UI"
            fallbackFontFamily={["Arial", "sans-serif"]}
            fontWeight={400}
            fontStyle="normal"
          />
          <style dangerouslySetInnerHTML={{ __html: darkStyles }} />
        </Head>
        <Body className="e-page bg-muted m-0 p-0">
          <Preview>{preview}</Preview>
          <Section className="e-page bg-muted px-2 py-6">
            <Container className="e-card bg-card text-card-foreground rounded-md">
              {/* Webmail drops <html> and <body>: the card has its own direction. */}
              <div
                lang={locale}
                dir={dir}
                className="p-6"
                style={{ textAlign: dir === "rtl" ? "right" : "left" }}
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
