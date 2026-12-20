import { BRAND, BRAND_COLORS } from "@workspace/shared/constants";

import { appConfig } from "~/config/app";
import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";

import type { MetadataRoute } from "next";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const { t } = await getTranslation({ locale: appConfig.locale });
  // "/" resolves to the visitor's locale; keeps the installed PWA id stable.
  const startUrl = pathsConfig.index;

  return {
    id: startUrl,
    // One manifest for every language: the brand name is the same in both.
    name: BRAND.name,
    short_name: BRAND.name,
    description: t("marketing:product.description"),
    lang: appConfig.locale,
    dir: appConfig.locale === "ar" ? "rtl" : "ltr",
    start_url: startUrl,
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: BRAND_COLORS.paper,
    theme_color: BRAND_COLORS.indigo,
    categories: ["business", "productivity"],
    icons: [
      {
        src: "/favicon.ico",
        sizes: "48x48",
        type: "image/x-icon",
        purpose: "any",
      },
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
      {
        src: "/apple-icon.png",
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/images/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/images/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/images/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: t("common:goToDashboard"),
        short_name: t("common:dashboard"),
        url: pathsConfig.dashboard.user.index,
      },
    ],
  };
}
