import { cn } from "@workspace/ui";

import { getTranslation } from "~/lib/i18n";

import styles from "./home.module.css";
import { Rich } from "./rich";

import type { FilmId } from "./films";
import type { CSSProperties } from "react";

/** When a line of a chat shows, counted from the start of its scene. */
export const at = (seconds: number) =>
  ({ "--t": `${seconds}s` }) as CSSProperties;

/** What a customer of one of the example shops asks, and the agent's answer. */
export const Talk = async ({ film }: { film: FilmId }) => {
  const { t } = await getTranslation({ ns: "marketing" });
  return (
    <>
      <p className={cn(styles.bub, styles.cu, styles.late)} style={at(0.3)}>
        {t(`landing.hero.films.${film}.ask`)}
      </p>
      <p className={cn(styles.bub, styles.it, styles.late)} style={at(0.9)}>
        <span>
          <Rich k={`landing.hero.films.${film}.reply`} />
        </span>
      </p>
      {/* An appointment request has no source. */}
      {film === "salon" ? null : (
        <p className={cn(styles.src, styles.late)} style={at(2)}>
          {t(`landing.hero.films.${film}.source`)}
        </p>
      )}
    </>
  );
};
