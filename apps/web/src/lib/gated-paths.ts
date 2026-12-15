import { isComparisonsPublished } from "~/config/comparisons";

/** Sections behind the competitor-pages flag (#849). */
const COMPETITOR_SECTIONS = new Set(["compare", "alternatives"]);

/**
 * `/<locale>/compare/*` and `/<locale>/alternatives/*` while the
 * competitor-pages flag is off (#849). The proxy answers them with the
 * locale's 404: the pages' own `notFound()` renders on demand under the
 * marketing layout's session read and fails with a 500 in production.
 */
export const isGatedPath = (
  pathname: string,
  locales: readonly string[],
): boolean => {
  const [, locale, section] = pathname.split("/");
  return (
    !!locale &&
    locales.includes(locale) &&
    !!section &&
    COMPETITOR_SECTIONS.has(section) &&
    !isComparisonsPublished()
  );
};

/** An unmatched path under the locale: it renders that locale's 404. */
export const gatedRewritePath = (pathname: string): string =>
  `/${pathname.split("/")[1]}/__gated`;
