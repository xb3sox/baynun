import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { EvidenceLine } from "@workspace/ui-web/evidence-line";
import { Icons } from "@workspace/ui-web/icons";

import { getTranslation } from "~/lib/i18n";

import styles from "./landing.module.css";
import { AgentBubble, Container, Sample } from "./primitives";
import { Rich } from "./rich";

/**
 * It tells the customer when it has no answer, and the question waits for the
 * owner in the customer's own words.
 */
export const Gaps = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <section aria-labelledby="gaps-title" className={styles.gaps}>
      <Container>
        <div className={cn(styles.axis, "items-end")}>
          <h2 id="gaps-title" className="type-h2 text-balance">
            {t("landing.gaps.title")}
          </h2>
          <p className={cn(styles.body, "min-[940px]:mt-0")}>
            {t("landing.gaps.body")}
          </p>
        </div>
        <figure>
          <EvidenceLine
            place="no-source"
            className="mt-7 min-[940px]:mt-13"
            relation={t("landing.gaps.relation")}
            message={<Rich k="landing.picture.rows.question.message" />}
            reply={<AgentBubble>{t("landing.gaps.reply")}</AgentBubble>}
            record={
              <>
                <p className={styles.kind}>
                  <Icons.MessageCircleQuestion
                    aria-hidden
                    className="size-4.5"
                  />
                  {t("landing.gaps.kind")}
                </p>
                <p className="evidence-line">
                  <Rich k="landing.picture.rows.question.record" />
                </p>
              </>
            }
            detail={
              <p className="text-muted-foreground font-medium">
                {t("landing.gaps.times")}
              </p>
            }
            footer={
              <div className={styles.answer}>
                <p className={styles.answerField}>
                  <span className="text-muted-foreground block text-base font-medium">
                    {t("landing.gaps.answerLabel")}
                  </span>
                  {t("landing.gaps.answer")}
                </p>
                {/* Drawn, not a control. */}
                <span
                  aria-hidden
                  className={buttonVariants({
                    size: "lg",
                    className: "pointer-events-none",
                  })}
                >
                  {t("landing.gaps.add")}
                </span>
              </div>
            }
          />
          <Sample as="figcaption" className={styles.sample} />
        </figure>
      </Container>
    </section>
  );
};
