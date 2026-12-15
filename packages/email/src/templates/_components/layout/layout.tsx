import { oklch, formatHex } from "culori";
import { Container, Font, Head, Html, Section, Tailwind } from "react-email";

import { getLanguageDirection } from "@workspace/i18n";
import { getTranslation } from "@workspace/i18n/server";
import { mapValues } from "@workspace/shared/utils";
import { themes, ThemeMode } from "@workspace/ui";

import { Footer } from "./footer";
import { Header } from "./header";

import type { PropsWithChildren } from "react";

// One theme only. Reading it directly (not via env.EMAIL_THEME) keeps a stale or
// unvalidated value from crashing every email at import.
const variables = themes.wasil[ThemeMode.LIGHT];
const colors = mapValues(variables, ([l, c, h, alpha]) =>
  formatHex(
    oklch({
      mode: "oklch",
      l,
      c,
      h,
      alpha,
    }),
  ),
);

// Async so the footer copy is translated before <Tailwind>, which walks its
// children synchronously and cannot await components.
export const Layout = async ({
  children,
  origin,
  locale,
}: PropsWithChildren<{ origin?: string | null; locale?: string }>) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <Html lang={locale} dir={getLanguageDirection(locale)}>
      <Head>
        <Font
          fontFamily="Geist"
          fallbackFontFamily="Arial"
          fontWeight={400}
          fontStyle="normal"
          webFont={{
            url: "https://fonts.gstatic.com/s/geist/v3/gyByhwUxId8gMEwYGFWNOITddY4.woff2",
            format: "woff2",
          }}
        />
      </Head>
      <Tailwind
        config={{
          theme: {
            extend: {
              colors,
            },
          },
        }}
      >
        <Section className="p-1">
          <Container className="bg-card text-card-foreground rounded-lg p-6">
            {origin && <Header origin={origin} />}
            {children}
            {origin && (
              <Footer
                origin={origin}
                supportLabel={t("lifecycleEmail.footer.support")}
                helpLabel={t("lifecycleEmail.footer.help")}
                // The resolved language, so the lockup and help link follow
                // the same fallback as the translated content.
                locale={i18n.language}
              />
            )}
          </Container>
        </Section>
      </Tailwind>
    </Html>
  );
};
