import { numberLocale } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Icons } from "@workspace/ui-web/icons";
import { Table } from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { getCachedChallengeScoreboard } from "~/modules/marketing/challenge/scoreboard";
import {
  Section,
  SectionBadge,
  SectionDescription,
  SectionHeader,
  SectionTitle,
} from "~/modules/marketing/layout/section";

export const generateMetadata = getMetadata({
  title: "marketing:challenge.label",
  description: "marketing:challenge.description",
  canonical: pathsConfig.marketing.challenge,
});

const OUTCOMES = ["answered", "refused", "wrong"] as const;

const OUTCOME_BADGE = {
  answered: "success",
  refused: "outline",
  wrong: "destructive",
} as const;

/**
 * Public dialect challenge scoreboard (issue #583): the challenge agent's
 * replies counted as answered, refused or wrong per dialect, from recorded
 * replies and the owner's review only. Messages appear only with the
 * asker's consent.
 */
export default async function ChallengePage() {
  const [{ t, i18n }, board] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getCachedChallengeScoreboard(),
  ]);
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

  return (
    <Section>
      <SectionHeader>
        <SectionBadge>{t("challenge.label")}</SectionBadge>
        <SectionTitle as="h1">
          {board.configured ? t("challenge.title") : t("challenge.upcoming")}
        </SectionTitle>
        <SectionDescription>{t("challenge.description")}</SectionDescription>
      </SectionHeader>

      {board.configured ? (
        <>
          <section
            aria-labelledby="challenge-totals"
            className="flex w-full max-w-5xl flex-col gap-6"
          >
            <h2
              id="challenge-totals"
              className="font-heading text-2xl font-semibold"
            >
              {t("challenge.totalsTitle")}
            </h2>
            <dl className="grid gap-4 sm:grid-cols-3">
              {OUTCOMES.map((outcome) => (
                <div
                  key={outcome}
                  className="bg-background flex flex-col gap-2 rounded-2xl border p-6"
                >
                  <dt className="font-heading text-lg font-semibold">
                    {t(`challenge.outcomes.${outcome}`)}
                  </dt>
                  <dd className="font-heading text-4xl font-semibold tabular-nums">
                    {number.format(board.total[outcome])}
                  </dd>
                  <dd className="text-muted-foreground text-sm text-pretty">
                    {t(`challenge.outcomeHelp.${outcome}`)}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          <section
            aria-labelledby="challenge-dialects"
            className="flex w-full max-w-5xl flex-col gap-4"
          >
            <h2
              id="challenge-dialects"
              className="font-heading text-2xl font-semibold"
            >
              {t("challenge.byDialectTitle")}
            </h2>
            <div className="overflow-hidden rounded-2xl border">
              <Table className="text-start">
                <caption className="sr-only">
                  {t("challenge.tableCaption")}
                </caption>
                <thead className="bg-muted/50">
                  <tr>
                    <th scope="col" className="p-4 text-start font-semibold">
                      {t("challenge.dialectColumn")}
                    </th>
                    {OUTCOMES.map((outcome) => (
                      <th
                        key={outcome}
                        scope="col"
                        className="p-4 text-start font-semibold"
                      >
                        {t(`challenge.outcomes.${outcome}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {board.dialects.map((row) => (
                    <tr key={row.dialect} className="border-t">
                      <th scope="row" className="p-4 text-start font-medium">
                        {t(`challenge.dialects.${row.dialect}`)}
                      </th>
                      {OUTCOMES.map((outcome) => (
                        <td key={outcome} className="p-4 tabular-nums">
                          {number.format(row[outcome])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
            <p className="text-muted-foreground text-sm text-pretty">
              {t("challenge.untaggedNote")}{" "}
              {t("challenge.updated", {
                time: time.format(new Date(board.generatedAt)),
              })}
            </p>
          </section>

          <section
            aria-labelledby="challenge-examples"
            className="flex w-full max-w-5xl flex-col gap-4"
          >
            <h2
              id="challenge-examples"
              className="font-heading text-2xl font-semibold"
            >
              {t("challenge.examplesTitle")}
            </h2>
            {board.examples.length ? (
              <ul className="grid gap-4 md:grid-cols-2">
                {board.examples.map((example, index) => (
                  <li
                    // Examples carry no id: the list is read-only, newest first.
                    key={index}
                    className="bg-background flex flex-col gap-3 rounded-2xl border p-6"
                  >
                    <div className="flex flex-wrap gap-2">
                      <Badge variant={OUTCOME_BADGE[example.outcome]}>
                        {t(`challenge.outcomes.${example.outcome}`)}
                      </Badge>
                      <Badge variant="outline">
                        {t(`challenge.dialects.${example.dialect}`)}
                      </Badge>
                    </div>
                    <dl className="flex flex-col gap-2 text-sm">
                      <dt className="font-semibold">
                        {t("challenge.question")}
                      </dt>
                      <dd className="text-pretty break-words" dir="auto">
                        {example.question ?? t("challenge.noQuestion")}
                      </dd>
                      <dt className="font-semibold">{t("challenge.reply")}</dt>
                      <dd
                        className="text-muted-foreground text-pretty break-words"
                        dir="auto"
                      >
                        {example.reply}
                      </dd>
                    </dl>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground rounded-2xl border p-6 text-sm">
                {t("challenge.examplesEmpty")}
              </p>
            )}
          </section>
        </>
      ) : (
        <p className="text-muted-foreground flex w-full max-w-5xl items-start gap-2 rounded-2xl border p-6 text-sm text-pretty">
          <Icons.Info aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>{t("challenge.notStarted")}</span>
        </p>
      )}

      <p className="text-muted-foreground flex w-full max-w-5xl items-start gap-2 text-sm text-pretty">
        <Icons.Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>{t("challenge.privacy")}</span>
      </p>
    </Section>
  );
}
