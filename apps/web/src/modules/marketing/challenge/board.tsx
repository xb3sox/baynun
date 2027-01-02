import { numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";
import {
  ExampleChat,
  ShopPicture,
} from "~/modules/marketing/demo/demo-example";
import demo from "~/modules/marketing/demo/demo.module.css";
import {
  PageBand,
  PageHead,
  PageOpening,
  PageSplit,
} from "~/modules/marketing/layout/page";
import site from "~/modules/marketing/layout/site.module.css";

import coffee from "../../../assets/home/coffee.webp";
import styles from "./challenge.module.css";

import type { getCachedChallengeScoreboard } from "./scoreboard";

const OUTCOMES = ["answered", "refused", "wrong"] as const;

interface ChallengeBoardProps {
  readonly board: Awaited<ReturnType<typeof getCachedChallengeScoreboard>>;
}

/** The counts, once the challenge has started; before that, only the plan. */
export const ChallengeBoard = async ({ board }: ChallengeBoardProps) => {
  const { t, i18n } = await getTranslation({ ns: "marketing" });
  const number = new Intl.NumberFormat(numberLocale(i18n.language), {
    numberingSystem: "latn",
  });
  const time = new Intl.DateTimeFormat(numberLocale(i18n.language), {
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Riyadh",
  });

  if (!board.configured) {
    return (
      <PageBand aria-labelledby="challenge-title" className={demo.demo}>
        <PageHead
          id="challenge-title"
          title={t("challenge.upcoming")}
          line={t("challenge.about")}
          className={demo.head}
        >
          <TurboLink
            href={`${pathsConfig.index}#try`}
            className={cn(site.btn, styles.start)}
          >
            {t("nav.try")}
          </TurboLink>
          <p className={cn(styles.note, styles.promise)}>
            {t("challenge.privacy")}
          </p>
        </PageHead>
        {/* The dialect is the point, so the chat stays Arabic on both sites. */}
        <ShopPicture image={coffee} label={t("challenge.example.label")}>
          <ExampleChat
            tag={t("challenge.dialects.hijazi")}
            ask={t("challenge.example.ask")}
            reply={t("challenge.example.reply")}
            isArabic
          />
        </ShopPicture>
      </PageBand>
    );
  }

  return (
    <>
      <PageOpening title={t("challenge.title")} line={t("challenge.line")} />

      <PageBand aria-labelledby="challenge-totals">
        <h2 id="challenge-totals" className="sr-only">
          {t("challenge.totalsTitle")}
        </h2>
        <dl className={styles.totals}>
          {OUTCOMES.map((outcome) => (
            <div key={outcome}>
              <dt>{t(`challenge.outcomes.${outcome}`)}</dt>
              <dd className={styles.count}>
                {number.format(board.total[outcome])}
              </dd>
              <dd className={styles.help}>
                {t(`challenge.outcomeHelp.${outcome}`)}
              </dd>
            </div>
          ))}
        </dl>
      </PageBand>

      <PageSplit
        titleId="challenge-dialects"
        title={t("challenge.byDialectTitle")}
      >
        <table className={styles.table}>
          <caption className="sr-only">{t("challenge.tableCaption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("challenge.dialectColumn")}</th>
              {OUTCOMES.map((outcome) => (
                <th key={outcome} scope="col">
                  {t(`challenge.outcomes.${outcome}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {board.dialects.map((row) => (
              <tr key={row.dialect}>
                <th scope="row">{t(`challenge.dialects.${row.dialect}`)}</th>
                {OUTCOMES.map((outcome) => (
                  <td key={outcome}>{number.format(row[outcome])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <p className={styles.note}>
          {t("challenge.untaggedNote")}{" "}
          {t("challenge.updated", {
            time: time.format(new Date(board.generatedAt)),
          })}
        </p>
      </PageSplit>

      <PageSplit
        titleId="challenge-examples"
        title={t("challenge.examplesTitle")}
      >
        {board.examples.length ? (
          <ul className={styles.examples}>
            {board.examples.map((example, index) => (
              // Examples carry no id: the list is read-only, newest first.
              <li key={index}>
                <p className={styles.kind}>
                  <b>{t(`challenge.outcomes.${example.outcome}`)}</b>
                  {" · "}
                  {t(`challenge.dialects.${example.dialect}`)}
                </p>
                <dl>
                  <dt>{t("challenge.question")}</dt>
                  <dd>
                    <bdi>{example.question ?? t("challenge.noQuestion")}</bdi>
                  </dd>
                  <dt>{t("challenge.reply")}</dt>
                  <dd>
                    <bdi>{example.reply}</bdi>
                  </dd>
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("challenge.examplesEmpty")}</p>
        )}
      </PageSplit>

      <PageBand className={styles.last}>
        <p className={styles.note}>{t("challenge.privacy")}</p>
      </PageBand>
    </>
  );
};
