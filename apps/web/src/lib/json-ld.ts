import { toPlainAnswer } from "~/modules/marketing/home/faq-items";

/**
 * Structured data for the landing page. Limited to facts the page states:
 * who we are, the site, the product and the FAQ it shows. No offers, prices,
 * ratings or reviews.
 */

interface LandingJsonLdInput {
  /** Public origin, no trailing slash. */
  readonly base: string;
  /** Absolute URL of this page in this language. */
  readonly url: string;
  readonly locale: string;
  readonly locales: readonly string[];
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly productDescription: string;
  /** The FAQ exactly as the page shows it (question, answer markup). */
  readonly faq: readonly { question: string; answer: string }[];
  /** Support inbox the footer shows; omitted when unset. */
  readonly contactEmail?: string | null;
}

export const buildLandingJsonLd = ({
  base,
  url,
  locale,
  locales,
  name,
  title,
  description,
  productDescription,
  faq,
  contactEmail,
}: LandingJsonLdInput) => ({
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${base}/#organization`,
      name,
      url: base,
      logo: `${base}/icon.svg`,
      ...(contactEmail && {
        contactPoint: [
          {
            "@type": "ContactPoint",
            contactType: "customer support",
            email: contactEmail,
            availableLanguage: [...locales],
          },
        ],
      }),
    },
    {
      "@type": "WebSite",
      "@id": `${base}/#website`,
      name,
      url: base,
      inLanguage: [...locales],
      publisher: { "@id": `${base}/#organization` },
    },
    {
      "@type": "WebPage",
      "@id": `${url}#webpage`,
      url,
      name: title,
      description,
      inLanguage: locale,
      isPartOf: { "@id": `${base}/#website` },
    },
    {
      "@type": "SoftwareApplication",
      name,
      url,
      description: productDescription,
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      inLanguage: [...locales],
      publisher: { "@id": `${base}/#organization` },
    },
    {
      "@type": "FAQPage",
      "@id": `${url}#faq`,
      url: `${url}#faq`,
      inLanguage: locale,
      isPartOf: { "@id": `${url}#webpage` },
      mainEntity: faq.map(({ question, answer }) => ({
        "@type": "Question",
        name: question,
        acceptedAnswer: { "@type": "Answer", text: toPlainAnswer(answer) },
      })),
    },
  ],
});

interface ComparisonJsonLdInput {
  /** Absolute URL of this page in this language. */
  readonly url: string;
  readonly locale: string;
  /** The visible breadcrumb trail, home first, this page last. */
  readonly breadcrumbs: readonly { name: string; url: string }[];
  /** The FAQ exactly as the page shows it. */
  readonly faq: readonly { question: string; answer: string }[];
}

/** Breadcrumb and FAQ structured data for a comparison page (#123). */
export const buildComparisonJsonLd = ({
  url,
  locale,
  breadcrumbs,
  faq,
}: ComparisonJsonLdInput) => {
  const breadcrumbList = {
    "@type": "BreadcrumbList",
    "@id": `${url}#breadcrumb`,
    itemListElement: breadcrumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: crumb.url,
    })),
  };
  const faqPage = {
    "@type": "FAQPage",
    "@id": `${url}#faq`,
    url,
    inLanguage: locale,
    mainEntity: faq.map(({ question, answer }) => ({
      "@type": "Question",
      name: question,
      acceptedAnswer: { "@type": "Answer", text: toPlainAnswer(answer) },
    })),
  };

  return {
    "@context": "https://schema.org",
    "@graph": [breadcrumbList, faqPage] as const,
  };
};

interface Crumb {
  readonly name: string;
  /** Absolute URL of the crumb's page. */
  readonly url: string;
}

/** Breadcrumb trail, home first, the current page last. */
export const buildBreadcrumbJsonLd = (crumbs: readonly Crumb[]) => ({
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: crumbs.map(({ name, url }, i) => ({
    "@type": "ListItem",
    position: i + 1,
    name,
    item: url,
  })),
});

interface ArticleJsonLdInput {
  /** Public origin, no trailing slash. */
  readonly base: string;
  /** Absolute URL of this article in this language. */
  readonly url: string;
  readonly locale: string;
  /** Publisher (site) name. */
  readonly name: string;
  readonly headline: string;
  readonly description: string;
  /** Thumbnail, absolute or site-relative. */
  readonly image: string;
  readonly publishedAt: Date;
  readonly modifiedAt: string;
}

/** A blog post, with the fields the page shows (title, summary, date, image). */
export const buildArticleJsonLd = ({
  base,
  url,
  locale,
  name,
  headline,
  description,
  image,
  publishedAt,
  modifiedAt,
}: ArticleJsonLdInput) => ({
  "@context": "https://schema.org",
  "@type": "Article",
  headline,
  description,
  inLanguage: locale,
  image: new URL(image, `${base}/`).toString(),
  datePublished: publishedAt.toISOString(),
  dateModified: modifiedAt,
  mainEntityOfPage: { "@type": "WebPage", "@id": url },
  publisher: {
    "@type": "Organization",
    "@id": `${base}/#organization`,
    name,
    logo: { "@type": "ImageObject", url: `${base}/icon.svg` },
  },
});

/** One plan price as the pricing page shows it. */
interface PricingOffer {
  readonly name: string;
  /** Major units (SAR), before VAT. */
  readonly price: number;
  readonly currency: string;
  /** UN/CEFACT billing unit: `MON` a month, `ANN` a year. */
  readonly unitCode: "MON" | "ANN";
}

interface PricingJsonLdInput {
  /** Absolute URL of the pricing page in this language. */
  readonly url: string;
  readonly name: string;
  readonly description: string;
  /** Prices exactly as the page shows them (monthly and yearly). */
  readonly offers: readonly PricingOffer[];
}

/** Product + Offers for the pricing page, matching the visible prices. */
export const buildPricingJsonLd = ({
  url,
  name,
  description,
  offers,
}: PricingJsonLdInput) => ({
  "@context": "https://schema.org",
  "@type": "Product",
  name,
  description,
  url,
  offers: offers.map((offer) => ({
    "@type": "Offer",
    name: offer.name,
    price: offer.price.toFixed(2),
    priceCurrency: offer.currency,
    url,
    priceSpecification: {
      "@type": "UnitPriceSpecification",
      price: offer.price.toFixed(2),
      priceCurrency: offer.currency,
      unitCode: offer.unitCode,
      valueAddedTaxIncluded: false,
    },
  })),
});

/** Inline `<script type="application/ld+json">` body, safe against `</script>`. */
export const toJsonLdScript = (data: unknown) =>
  JSON.stringify(data).replace(/</g, "\\u003c");
