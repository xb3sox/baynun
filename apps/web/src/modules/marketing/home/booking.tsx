import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";

import { getTranslation } from "~/lib/i18n";

import styles from "./landing.module.css";
import { AgentBubble, Container, Sample } from "./primitives";

/** A sample number, always read left to right. */
const PHONE = "05• ••• 1234";

/**
 * It takes the appointment request; the team confirms. One message, set as a
 * sentence: each phrase drops into the field it fills. The words and fields
 * share one grid, so a line always falls from its own words.
 */
export const Booking = async () => {
  const { t } = await getTranslation({ ns: "marketing" });
  const phone = <bdi dir="ltr">{PHONE}</bdi>;

  return (
    <section aria-labelledby="booking-title" className={styles.booking}>
      <Container>
        <div className={cn(styles.axis, "items-end")}>
          <h2 id="booking-title" className="type-h2 text-balance">
            {t("landing.booking.title")}
          </h2>
          <p className={cn(styles.body, "min-[940px]:mt-0")}>
            {t("landing.booking.body")}
          </p>
        </div>
        <figure>
          <div className={styles.drops}>
            <span aria-hidden className={styles.dropsBubble} />
            <p className={styles.dropsMessage}>
              <span>{t("landing.booking.message.ask")}</span>{" "}
              <span>
                <mark>{t("landing.booking.message.service")}</mark>
              </span>{" "}
              <span>
                <mark>{t("landing.booking.message.time")}</mark>
              </span>{" "}
              <span className={styles.joiner}>
                {t("landing.booking.message.name")}
              </span>{" "}
              <span>
                <mark>{t("landing.booking.customer")}</mark>
              </span>{" "}
              <span className={styles.joiner}>
                {t("landing.booking.message.phone")}
              </span>{" "}
              <span>
                <mark>{phone}</mark>
              </span>
            </p>
            {[2, 3, 5, 7].map((column) => (
              <span
                key={column}
                aria-hidden
                className={styles.wire}
                style={{ gridColumn: column }}
              />
            ))}
            <p className="sr-only">{t("landing.booking.relation")}</p>
            <div className={cn(styles.record, styles.request)}>
              <span aria-hidden className={styles.recordFill} />
              <p className={styles.recordKind}>
                {t("landing.booking.request.kind")}
              </p>
              <p className={styles.field}>{t("landing.booking.customer")}</p>
              <p className={styles.field}>
                <mark>{t("landing.booking.message.service")}</mark>
              </p>
              <p className={styles.field}>
                <mark>{t("landing.booking.request.time")}</mark>
              </p>
              <div className={styles.check}>
                <p>{t("landing.booking.request.check")}</p>
                {/* Drawn, not a control. */}
                <span
                  aria-hidden
                  className={buttonVariants({
                    className: "pointer-events-none",
                  })}
                >
                  {t("landing.booking.request.confirm")}
                </span>
              </div>
            </div>
            <div className={cn(styles.record, styles.lead)}>
              <span aria-hidden className={styles.recordFill} />
              <p className={styles.recordKind}>{t("landing.booking.lead")}</p>
              <p className={styles.field}>
                <mark>{t("landing.booking.customer")}</mark>
              </p>
              <p className={styles.field}>
                <mark>{phone}</mark>
              </p>
            </div>
            <AgentBubble className={styles.dropsReply}>
              {t("landing.booking.reply")}
            </AgentBubble>
          </div>
          <Sample
            as="figcaption"
            text={t("landing.booking.example")}
            className={styles.dropsSample}
          />
        </figure>
      </Container>
    </section>
  );
};
