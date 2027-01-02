import { Trans } from "@workspace/i18n";

import { getTranslation } from "~/lib/i18n";

import styles from "./home.module.css";

import type { FilmId } from "./films";
import type { ReactElement } from "react";

/**
 * What the markup in the home texts draws: `<line>` a line of a headline,
 * `<wide>` a mark that only shows while both lines are one, `<turn/>` where a
 * message breaks.
 */
const COMPONENTS: Readonly<Record<string, ReactElement>> = {
  line: <span />,
  wide: <i className={styles.wide} />,
  turn: <br />,
};

type RichKey =
  | `landing.${"hero" | "gaps" | "steps" | "final"}.title`
  | `landing.hero.films.${FilmId}.reply`
  | `landing.answers.${"filter" | "open"}.reply`
  | `landing.steps.talk.${"details" | "person" | "team"}`;

/** A home page text with its markup drawn. */
export const Rich = async ({ k }: { k: RichKey }) => {
  const { t, i18n } = await getTranslation({ ns: "marketing" });
  return <Trans i18n={i18n} t={t} i18nKey={k} components={COMPONENTS} />;
};
