import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";

import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import styles from "./landing.module.css";
import { OpeningPicture } from "./opening-picture";
import { Container } from "./primitives";
import { Rich } from "./rich";

/**
 * The opening (BRAND §1.2, #1057): what the agent does, the one action, and
 * the proof in the first screen: four customers' own words, each joined to the
 * row it becomes in the owner's dashboard. The text is painted at once; only
 * the lines are drawn in.
 */
export const Hero = async () => {
  const [{ t }, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getSession(),
  ]);

  return (
    <section aria-labelledby="hero-title" className={styles.opening}>
      <Container>
        <h1 id="hero-title" className="type-h1 text-balance">
          <Rich
            k="landing.hero.title"
            components={{
              line: <span className="block" />,
              yours: <span className="text-primary" />,
            }}
          />
        </h1>
        <div className={cn(styles.axis, styles.pitch)}>
          <p className="type-body text-pretty max-sm:hidden">
            {t("landing.hero.lede")}
          </p>
          <p className="type-body text-pretty max-sm:leading-relaxed sm:hidden">
            {t("landing.hero.ledeShort")}
          </p>
          <div className={styles.start}>
            <CtaButton
              initialSession={session}
              label={t("landing.hero.primaryCta")}
              className={buttonVariants({ size: "lg" })}
            />
            <a
              href="#how"
              className={buttonVariants({
                size: "lg",
                variant: "outline",
                className: "font-semibold",
              })}
            >
              {t("landing.hero.secondaryCta")}
            </a>
          </div>
        </div>
      </Container>
      <OpeningPicture />
    </section>
  );
};
