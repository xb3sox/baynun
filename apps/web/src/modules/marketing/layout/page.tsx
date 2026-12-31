import { cn } from "@workspace/ui";

import { getLocale } from "~/lib/i18n";
import { alanSans, preloadHeadlineFont } from "~/modules/marketing/home/fonts";

import styles from "./page.module.css";
import site from "./site.module.css";

import type { ComponentProps, ReactNode } from "react";

/**
 * Around everything an inner page shows. `data-page` gives the page, the
 * header and the footer the warm ground and side lines of the home page, and
 * keeps the header button quiet: the page has its own main button
 * (`site.module.css`). It styles no text, so articles keep their own.
 */
export const SitePage = async ({
  className,
  ...props
}: ComponentProps<"div">) => {
  preloadHeadlineFont(await getLocale());

  return (
    <div
      {...props}
      data-page
      className={cn(site.site, styles.page, alanSans.variable, className)}
    />
  );
};

/** One band of the page, with a line across the window above it. */
export const PageBand = ({
  className,
  children,
  ...props
}: ComponentProps<"section">) => (
  <section {...props} className={styles.band}>
    <div className={cn(site.frame, className)}>{children}</div>
  </section>
);

interface PageHeadProps {
  /** On the `h1`, for the band's `aria-labelledby`. */
  readonly id?: string;
  /** Above the title: where this page belongs. */
  readonly over?: ReactNode;
  readonly title: ReactNode;
  /** One short sentence, only when it says what the title cannot. */
  readonly line?: ReactNode;
  readonly className?: string;
  /** Under the line: a date, a few links, a search field. */
  readonly children?: ReactNode;
}

/** The page's title and its line, for a band that holds more than these. */
export const PageHead = ({
  id,
  over,
  title,
  line,
  className,
  children,
}: PageHeadProps) => (
  <header className={cn(styles.head, className)}>
    {over}
    <h1 id={id} className={styles.title}>
      {title}
    </h1>
    {line && <p className={styles.line}>{line}</p>}
    {children}
  </header>
);

/** How every inner page opens. */
export const PageOpening = ({ id = "page-title", ...head }: PageHeadProps) => (
  <PageBand aria-labelledby={id}>
    <PageHead {...head} id={id} />
  </PageBand>
);

interface PageSplitProps extends Omit<ComponentProps<"section">, "title"> {
  readonly titleId: string;
  readonly title: ReactNode;
}

/** A band with its title at the start and its content in the wide column. */
export const PageSplit = ({
  titleId,
  title,
  children,
  ...props
}: PageSplitProps) => (
  <PageBand
    {...props}
    aria-labelledby={props["aria-labelledby"] ?? titleId}
    className={styles.split}
  >
    <h2 id={titleId} tabIndex={-1} className={styles.subtitle}>
      {title}
    </h2>
    <div className={styles.wide}>{children}</div>
  </PageBand>
);
