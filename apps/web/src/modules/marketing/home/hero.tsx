import { cn } from "@workspace/ui";

import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { CtaButton } from "~/modules/marketing/layout/cta-button";
import site from "~/modules/marketing/layout/site.module.css";

import { FilmRow } from "./film-row";
import { FILMS } from "./films";
import styles from "./home.module.css";
import { Rich } from "./rich";
import { Talk } from "./talk";

/** The opening: the promise, two ways in, and the agent at work in four shops. */
export const Hero = async () => {
  const [{ t }, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getSession(),
  ]);

  return (
    <section aria-labelledby="hero-title" className={styles.section}>
      <div className={cn(site.frame, styles.hero)}>
        <div className={styles.lead}>
          <h1 id="hero-title">
            <Rich k="landing.hero.title" />
          </h1>
          <p>{t("landing.hero.lede")}</p>
          <div className={styles.acts} data-acts>
            <a href="#try" className={site.btn}>
              {t("landing.hero.primaryCta")}
            </a>
            <CtaButton
              initialSession={session}
              label={t("landing.hero.secondaryCta")}
              className={cn(site.btn, site.two)}
            />
          </div>
        </div>
        <FilmRow
          films={FILMS.map((film) => ({
            ...film,
            shop: t(`landing.hero.films.${film.id}.shop`),
            label: t(`landing.hero.films.${film.id}.label`),
            talk: <Talk film={film.id} />,
          }))}
          pauseLabel={t("landing.hero.pause")}
          playLabel={t("landing.hero.play")}
        />
        <p className={cn(styles.tiny, styles.aside)}>
          {t("landing.hero.examples")}
        </p>
      </div>
    </section>
  );
};
