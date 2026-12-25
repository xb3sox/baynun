import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";

import { getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import { CtaButton } from "~/modules/marketing/layout/cta-button";

import styles from "./landing.module.css";
import { Container } from "./primitives";
import { Rich } from "./rich";

/** The closing band (BRAND §4.4): the last phrase runs into the button. */
export const FinalCta = async () => {
  const [{ t }, session] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getSession(),
  ]);

  return (
    <section aria-labelledby="final-title" className={styles.closing}>
      <Container className={cn(styles.axis, "items-end")}>
        <h2
          id="final-title"
          className={cn("type-closing", styles.words, styles.closingLine)}
        >
          <Rich k="landing.final.title" components={{ kept: <mark /> }} />
        </h2>
        <CtaButton
          initialSession={session}
          label={t("landing.hero.primaryCta")}
          className={buttonVariants({
            variant: "band",
            size: "band",
            className: styles.closingButton,
          })}
        />
      </Container>
    </section>
  );
};
