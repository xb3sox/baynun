import { cn } from "@workspace/ui";
import { Count } from "@workspace/ui-web/count";
import { EvidenceLanding, EvidenceLine } from "@workspace/ui-web/evidence-line";
import { Icons } from "@workspace/ui-web/icons";

import { getTranslation } from "~/lib/i18n";

import styles from "./landing.module.css";
import { Container } from "./primitives";
import { Rich } from "./rich";

/** The four groups of the home panel (BRAND §1.2), in the panel's order. */
const ROWS = [
  { id: "waiting", icon: Icons.Headset, isWaiting: true, hasLink: true },
  { id: "question", icon: Icons.MessageCircleQuestion },
  { id: "appointment", icon: Icons.ClockFading, hasLink: true },
  { id: "lead", icon: Icons.UserRoundPlus, hasLink: true },
] as const satisfies readonly {
  id: string;
  icon: (typeof Icons)[keyof typeof Icons];
  isWaiting?: boolean;
  hasLink?: boolean;
}[];

/**
 * The proof: customers' messages on sand, and one panel they fill. Sample
 * data, and a drawing: the "open" labels are not links.
 */
export const OpeningPicture = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <figure className={styles.picture}>
      <Container>
        <div className={styles.pictureInner}>
          <div className={styles.pictureHead}>
            <figcaption className={styles.shop}>
              <b className="text-foreground font-semibold">
                {t("landing.picture.shop")}
              </b>{" "}
              {t("landing.example")}
            </figcaption>
            <div className={styles.panelTitle}>
              <h2>{t("landing.picture.title")}</h2>
              <Count className={styles.panelCount}>{ROWS.length}</Count>
            </div>
          </div>
          <ul>
            {ROWS.map((row, index) => {
              const Icon = row.icon;
              const isWaiting = "isWaiting" in row;
              return (
                <li key={row.id} className={styles.row}>
                  <EvidenceLine
                    place="picture"
                    index={index}
                    relation={t(`landing.picture.rows.${row.id}.relation`)}
                    message={
                      <>
                        <cite className={styles.who}>
                          {t(`landing.picture.rows.${row.id}.name`)}
                        </cite>{" "}
                        <Rich k={`landing.picture.rows.${row.id}.message`} />
                      </>
                    }
                    record={
                      <>
                        <p
                          className={cn(
                            styles.kind,
                            isWaiting && "text-warning font-semibold",
                          )}
                        >
                          <Icon
                            aria-hidden
                            className={cn(
                              "size-4.5",
                              !isWaiting && "text-muted-foreground",
                            )}
                          />
                          {t(`landing.picture.rows.${row.id}.kind`)}
                          <Count
                            tone={isWaiting ? "warning" : "secondary"}
                            className="max-md:hidden"
                          >
                            1
                          </Count>
                        </p>
                        {isWaiting ? (
                          // Her name: the row she became, not words she wrote.
                          <EvidenceLanding isResult>
                            {t(`landing.picture.rows.${row.id}.record`)}
                          </EvidenceLanding>
                        ) : (
                          <p className="evidence-line">
                            <Rich k={`landing.picture.rows.${row.id}.record`} />
                          </p>
                        )}
                        {"hasLink" in row ? (
                          <span aria-hidden className={styles.open}>
                            {t(`landing.picture.rows.${row.id}.open`)}
                            <Icons.ArrowRight className="size-4 rtl:-scale-x-100" />
                          </span>
                        ) : null}
                      </>
                    }
                  />
                </li>
              );
            })}
          </ul>
        </div>
      </Container>
    </figure>
  );
};
