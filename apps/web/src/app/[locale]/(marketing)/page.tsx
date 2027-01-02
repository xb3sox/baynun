import { preload } from "react-dom";

import { config } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { appConfig } from "~/config/app";
import { claims } from "~/config/claims";
import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { buildLandingJsonLd, toJsonLdScript } from "~/lib/json-ld";
import { getMetadata, seoOptions } from "~/lib/metadata";
import { toAbsoluteUrl } from "~/lib/seo";
import { Faq } from "~/modules/marketing/home/faq";
import { FAQ_ITEMS, faqAnswerKey } from "~/modules/marketing/home/faq-items";
import { FILMS } from "~/modules/marketing/home/films";
import { HashScroll } from "~/modules/marketing/home/hash-scroll";
import { Hero } from "~/modules/marketing/home/hero";
import { HomeShell } from "~/modules/marketing/home/home-shell";
import styles from "~/modules/marketing/home/home.module.css";
import { Invite } from "~/modules/marketing/home/invite";
import { Pricing } from "~/modules/marketing/home/pricing";
import { Deferred } from "~/modules/marketing/home/primitives";
import {
  Answers,
  Booking,
  Gaps,
  TakeOver,
} from "~/modules/marketing/home/scenes";
import { TryDemo } from "~/modules/marketing/home/try-demo";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";
import site from "~/modules/marketing/layout/site.module.css";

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

const FIRST_POSTER = FILMS[0]?.poster.src ?? "";

/** Placeholder heights in px (phone, tablet, desktop), close to the real ones. */
const room = (phone: number, tablet: number, desktop: number) =>
  ({
    "--phone": `${phone}px`,
    "--tablet": `${tablet}px`,
    "--desktop": `${desktop}px`,
  }) as React.CSSProperties;

/**
 * The home page, as the owner approved it on 31 December 2026 (copy in BRAND
 * §1.2): the promise over four shops at work, a try on the visitor's own shop,
 * one scene per ability, plans, questions and the invite form (#582). Each
 * ability is tied to a working one in `claims.test.ts`.
 *
 * Every section after the opening is `Deferred`: hash links scroll by the
 * placeholder heights before the sections render.
 */
export default function HomePage() {
  // The biggest thing on a phone. Asked for here, it goes out with the first
  // fonts and styles; from the row itself it waits behind the other weights.
  preload(FIRST_POSTER, { as: "image", fetchPriority: "high" });

  return (
    <HomeShell className={cn(site.site, styles.home)}>
      <JsonLd />
      <Hero />
      <HashScroll />
      <Deferred className={styles.deferred} style={room(820, 700, 472)}>
        <TryDemo />
      </Deferred>
      <Deferred className={styles.deferred} style={room(850, 820, 886)}>
        <Answers />
      </Deferred>
      <Deferred className={styles.deferred} style={room(1010, 900, 706)}>
        <Gaps />
      </Deferred>
      <Deferred className={styles.deferred} style={room(700, 640, 688)}>
        <Booking />
      </Deferred>
      <Deferred className={styles.deferred} style={room(980, 1100, 766)}>
        <TakeOver />
      </Deferred>
      <Deferred className={styles.deferred} style={room(830, 760, 825)}>
        <Pricing />
      </Deferred>
      <Deferred className={styles.deferred} style={room(530, 520, 554)}>
        <Faq />
      </Deferred>
      <Deferred className={styles.deferred} style={room(1100, 1050, 827)}>
        <Invite />
      </Deferred>
    </HomeShell>
  );
}
