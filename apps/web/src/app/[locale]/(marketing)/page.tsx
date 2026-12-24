import { config } from "@workspace/i18n";

import { appConfig } from "~/config/app";
import { claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { buildLandingJsonLd, toJsonLdScript } from "~/lib/json-ld";
import { getMetadata, seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { Answers } from "~/modules/marketing/home/answers";
import { Booking } from "~/modules/marketing/home/booking";
import { FinalCta } from "~/modules/marketing/home/closing";
import { Faq } from "~/modules/marketing/home/faq";
import { FAQ_ITEMS, faqAnswerKey } from "~/modules/marketing/home/faq-items";
import { Gaps } from "~/modules/marketing/home/gaps";
import { HashScroll } from "~/modules/marketing/home/hash-scroll";
import { Hero } from "~/modules/marketing/home/hero";
import { InboxPicture } from "~/modules/marketing/home/inbox-picture";
import { Pricing } from "~/modules/marketing/home/pricing";
import { Deferred } from "~/modules/marketing/home/primitives";
import { Steps } from "~/modules/marketing/home/steps";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";
import { Waitlist } from "~/modules/marketing/waitlist/section";

import env from "../../../../env.config";

export const generateMetadata = getMetadata({
  title: "marketing:landing.meta.title",
  description: "marketing:landing.meta.description",
  canonical: pathsConfig.index,
  // The title already opens with the name.
  hasBrandInTitle: true,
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
 * The landing (#1057, direction "Evidence"; copy in BRAND §1.2): the opening
 * and its proof, the inbox, one section per ability, plans, questions, the
 * invite form (#582) every main button leads to, and the closing band. Each
 * ability is tied to a working one in `claims.test.ts`.
 *
 * Every block below the opening is `Deferred`. Its placeholder heights
 * (phone, tablet, desktop) are close to the real ones: hash links scroll by
 * them before the blocks render.
 */
export default function HomePage() {
  return (
    <>
      <JsonLd />
      <Hero />
      <HashScroll />
      <Deferred className="[contain-intrinsic-size:auto_65rem] sm:[contain-intrinsic-size:auto_71rem] lg:[contain-intrinsic-size:auto_71rem]">
        <InboxPicture />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_59rem] sm:[contain-intrinsic-size:auto_46rem] lg:[contain-intrinsic-size:auto_41rem]">
        <Answers />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_65rem] sm:[contain-intrinsic-size:auto_45rem] lg:[contain-intrinsic-size:auto_51rem]">
        <Booking />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_70rem] sm:[contain-intrinsic-size:auto_57rem] lg:[contain-intrinsic-size:auto_48rem]">
        <Steps />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_49rem] sm:[contain-intrinsic-size:auto_43rem] lg:[contain-intrinsic-size:auto_44rem]">
        <Gaps />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_75rem] sm:[contain-intrinsic-size:auto_71rem] lg:[contain-intrinsic-size:auto_50rem]">
        <Pricing />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_39rem] sm:[contain-intrinsic-size:auto_36rem] lg:[contain-intrinsic-size:auto_36rem]">
        <Faq />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_46rem] sm:[contain-intrinsic-size:auto_35rem] lg:[contain-intrinsic-size:auto_37rem]">
        <Waitlist />
      </Deferred>
      <Deferred className="[contain-intrinsic-size:auto_26rem] sm:[contain-intrinsic-size:auto_21rem] lg:[contain-intrinsic-size:auto_29rem]">
        <FinalCta />
      </Deferred>
    </>
  );
}
