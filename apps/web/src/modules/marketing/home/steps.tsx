import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { getTranslation } from "~/lib/i18n";

import styles from "./landing.module.css";
import {
  AgentBubble,
  Container,
  CustomerBubble,
  Sample,
  TeamBubble,
} from "./primitives";
import { PLAIN, Rich } from "./rich";

/**
 * It follows the steps you wrote. The whole conversation, from the first
 * message, is what the teammate who takes over reads.
 */
export const Steps = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <section aria-labelledby="steps-title" className={styles.block}>
      <Container className={cn(styles.axis, styles.steps)}>
        <div className={styles.stepsIntro}>
          <h2 id="steps-title" className="type-h2 text-balance">
            {t("landing.steps.title")}
          </h2>
          <p className={styles.body}>{t("landing.steps.body")}</p>
        </div>
        <div className={styles.whole}>
          <CustomerBubble>{t("landing.steps.chat.reason")}</CustomerBubble>
          <AgentBubble>{t("landing.steps.chat.ask")}</AgentBubble>
          <CustomerBubble>
            <Rich k="landing.steps.chat.details" components={PLAIN} />
          </CustomerBubble>
          <AgentBubble>{t("landing.steps.chat.saved")}</AgentBubble>
          <CustomerBubble>
            <Rich k="landing.steps.chat.person" components={PLAIN} />
          </CustomerBubble>
          <p className="type-lead text-warning ps-1 font-semibold">
            {t("landing.steps.chat.paused")}
          </p>
        </div>
        <span aria-hidden className={styles.reach} />
        <div className={styles.handed}>
          <p className={cn(styles.kind, "text-warning font-semibold")}>
            <Icons.Headset aria-hidden className="size-4.5" />
            {t("landing.inbox.waiting")}
          </p>
          <p className={styles.handedName}>{t("landing.inbox.customer")}</p>
          <p className={cn(styles.words, styles.handedLine)}>
            <Rich k="landing.steps.record" />
          </p>
        </div>
        <div className={styles.person}>
          <span
            aria-hidden
            className="bg-foreground text-background grid size-11 shrink-0 place-items-center rounded-full"
          >
            <Icons.UserRound className="size-6" />
          </span>
          <TeamBubble>{t("landing.steps.reply")}</TeamBubble>
        </div>
        <Sample className={cn(styles.sample, "col-span-full")} />
      </Container>
    </section>
  );
};
