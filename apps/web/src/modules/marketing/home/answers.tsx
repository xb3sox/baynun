import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import { SourcePill } from "@workspace/ui-web/source-pill";

import { getTranslation } from "~/lib/i18n";

import styles from "./landing.module.css";
import { AgentBubble, Container, CustomerBubble, Sample } from "./primitives";
import { Rich } from "./rich";

/**
 * It answers from what you add. The line joins the customer's first message to
 * the conversation the team can open, never the answer to a phrase in the
 * source: the product does not know which phrase it came from (BRAND §4.4).
 */
export const Answers = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <section id="how" aria-labelledby="answers-title" className={styles.block}>
      <Container className={styles.axis}>
        <div className="flex flex-col">
          <h2 id="answers-title" className="type-h2 text-balance">
            {t("landing.answers.title")}
          </h2>
          <p className={styles.body}>{t("landing.answers.body")}</p>
          <div className={styles.source}>
            <p className={styles.sourceName}>
              <Icons.FileText aria-hidden className="size-5 shrink-0" />
              {t("landing.answers.source")}
            </p>
            <p>{t("landing.answers.quote")}</p>
          </div>
        </div>
        <div className={styles.kept}>
          <CustomerBubble>{t("landing.answers.question")}</CustomerBubble>
          <AgentBubble>{t("landing.answers.answer")}</AgentBubble>
          <SourcePill
            name={t("landing.answers.source")}
            className="ms-auto font-semibold"
          />
          <p className={styles.seen}>
            <Icons.Inbox aria-hidden className="size-5 shrink-0" />
            <span className={styles.words}>
              <Rich k="landing.answers.record" />
            </span>
          </p>
        </div>
        <Sample className={cn(styles.sample, "min-[940px]:col-start-2")} />
      </Container>
    </section>
  );
};
