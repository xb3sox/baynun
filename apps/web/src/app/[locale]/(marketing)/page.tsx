import { config } from "@workspace/i18n";

import { appConfig } from "~/config/app";
import { claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { buildLandingJsonLd, toJsonLdScript } from "~/lib/json-ld";
import { getMetadata, seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { FinalCta } from "~/modules/marketing/home/closing";
import { Faq } from "~/modules/marketing/home/faq";
import { FAQ_ITEMS, faqAnswerKey } from "~/modules/marketing/home/faq-items";
import { Features } from "~/modules/marketing/home/features";
import { HashScroll } from "~/modules/marketing/home/hash-scroll";
import { Hero } from "~/modules/marketing/home/hero";
import { Deferred } from "~/modules/marketing/home/primitives";
import { ProductVideo } from "~/modules/marketing/home/product-video";
import { SaudiReady } from "~/modules/marketing/home/saudi-ready";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";
import { Waitlist } from "~/modules/marketing/waitlist/section";

import env from "../../../../env.config";

export const generateMetadata = getMetadata({
  title: "marketing:landing.meta.title",
  description: "marketing:landing.meta.description",
  canonical: pathsConfig.index,
});

/** Organization, WebSite, WebPage, SoftwareApplication and the visible FAQ. */
const JsonLd = async () => {
  const [locale, { t }] = await Promise.all([
    getLocale(),
    getTranslation({ ns: "marketing" }),
  ]);
  const base = appConfig.url.replace(/\/+$/, "");

  const graph = buildLandingJsonLd({
    base,
    url: toAbsoluteUrl(seoOptions, locale, pathsConfig.index),
    locale,
    locales: config.locales,
    name: t("product.title"),
    title: t("landing.meta.title"),
    description: t("landing.meta.description"),
    productDescription: t("product.description"),
    // Same keys the visible FAQ renders, so the two cannot drift apart.
    faq: FAQ_ITEMS.map((item) => ({
      question: t(`landing.faq.items.${item}.q`),
      answer: t(faqAnswerKey(item, claims)),
    })),
    // The same inbox the footer shows.
    contactEmail: getCompanyIdentity(env, locale).supportEmail,
  });

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: toJsonLdScript(graph) }}
    />
  );
};

/**
 * The landing (#271, #281): hero (#278, the page's one ambient animation),
 * product video (#967, on request), feature tabs (#279), Saudi-ready (night band),
 * FAQ and the final call to action. The waitlist form (#582) stays above the
 * FAQ: it is a form, not a section of the story.
 * No prices on the page; the pricing page owns them (#70).
 *
 * Every block below the hero is `Deferred`. Its placeholder heights (phone,
 * then desktop) are close to the real ones: hash links scroll by them before
 * the blocks render.
 */
export default function HomePage() {
  return (
    <>
      <JsonLd />
      <Hero />
      <HashScroll />
      <Deferred className="[contain-intrinsic-size:auto_32rem] sm:[contain-intrinsic-size:auto_44rem] lg:[contain-intrinsic-size:auto_53rem]">
        <ProductVideo />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_71rem] sm:[contain-intrinsic-size:auto_74rem] lg:[contain-intrinsic-size:auto_62rem]">
        <Features />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_78rem] sm:[contain-intrinsic-size:auto_58rem] lg:[contain-intrinsic-size:auto_46rem]">
        <SaudiReady />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_52rem] sm:[contain-intrinsic-size:auto_50rem] lg:[contain-intrinsic-size:auto_34rem]">
        <Waitlist />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_52rem] sm:[contain-intrinsic-size:auto_57rem] lg:[contain-intrinsic-size:auto_50rem]">
        <Faq />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_39rem] sm:[contain-intrinsic-size:auto_43rem] lg:[contain-intrinsic-size:auto_43rem]">
        <FinalCta />
      </Deferred>
    </>
  );
}
