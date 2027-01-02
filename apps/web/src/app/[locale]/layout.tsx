import "~/assets/styles/globals.css";
import { notFound } from "next/navigation";

import { config, isLocaleSupported } from "@workspace/i18n";

import { getLocale, getTranslation } from "~/lib/i18n";
import { DEFAULT_VIEWPORT, generateDefaultMetadata } from "~/lib/metadata";
import { Providers } from "~/lib/providers/providers";
import { BaseLayout, preloadBodyFont } from "~/modules/common/layout/base";
import { OfflineBanner } from "~/modules/common/offline-banner";
import { Toaster } from "~/modules/common/toast";

export const viewport = DEFAULT_VIEWPORT;
export const generateMetadata = generateDefaultMetadata;

export function generateStaticParams() {
  return config.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getLocale();

  if (!isLocaleSupported(locale)) {
    return notFound();
  }
  preloadBodyFont(locale);
  const { t } = await getTranslation({ locale });

  return (
    <BaseLayout locale={locale}>
      <Providers locale={locale}>
        <OfflineBanner />
        {children}
        {/* Above the reply box of an open inbox conversation (#1058). */}
        <Toaster
          viewport={{
            "aria-label": t("common:notifications"),
            className:
              "bottom-[min(calc(var(--composer-height,0px)+1rem),calc(100dvh-8rem))]",
          }}
        />
      </Providers>
    </BaseLayout>
  );
}
