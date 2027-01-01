import { redirect } from "next/navigation";

import { Button } from "@workspace/ui-web/button";
import { Disclosure } from "@workspace/ui-web/disclosure";

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { AnalyticsError } from "~/modules/analytics/components/analytics-error";
import { PAGE } from "~/modules/analytics/components/analytics-frame";
import { Section } from "~/modules/analytics/components/insight-parts";
import { PerformanceTable } from "~/modules/analytics/components/performance-table";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatCount, formatTimeZone } from "~/modules/overview/lib/format";

import type { Performance } from "~/modules/analytics/components/performance-table";
import type { TeamRange } from "~/modules/analytics/lib/range";
import type { T } from "~/modules/overview/components/overview-parts";

const DEFINITIONS = [
  "firstResponse",
  "resolution",
  "ratings",
  "teams",
  "tests",
] as const;

/** Everything under the toolbar: it loads again for each range. */
export async function TeamPerformanceBody({
  organizationId,
  range,
  defaultHref,
  teamsHref,
}: {
  organizationId: string;
  range: TeamRange;
  /** Where a range the API refuses goes back to. */
  defaultHref: string;
  /** Where teams are made, for those who may. */
  teamsHref: string | null;
}) {
  const [{ t, i18n }, result] = await Promise.all([
    getTranslation({ ns: "dashboard" }),
    loadPerformance(organizationId, range),
  ]);
  if (!result.ok) {
    if (result.invalidRange) redirect(defaultHref);
    return <AnalyticsError title={t("analytics.team.error.title")} />;
  }
  return (
    <TeamPerformanceSections
      t={t}
      locale={i18n.language}
      report={result.report}
      teamsHref={teamsHref}
    />
  );
}

export function TeamPerformanceSections({
  t,
  locale,
  report,
  teamsHref,
}: {
  t: T;
  locale: string;
  report: Performance;
  teamsHref: string | null;
}) {
  const { staff, teams } = report;
  const ratings = staff.reduce((sum, { csat }) => sum + csat.up + csat.down, 0);
  return (
    <div className={PAGE}>
      <Section
        id="team-performance-staff"
        testId="team-performance-staff"
        title={t("analytics.team.staff.title")}
        note={<Count value={staff.length} locale={locale} />}
        action={
          ratings > 0 ? (
            <p className="text-muted-foreground text-sm tabular-nums">
              {t("analytics.team.ratings", {
                count: formatCount(ratings, locale),
              })}
            </p>
          ) : null
        }
      >
        <PerformanceTable
          t={t}
          locale={locale}
          title={t("analytics.team.staff.title")}
          nameLabel={t("analytics.team.staff.name")}
          rows={staff}
        />
      </Section>
      <Section
        id="team-performance-teams"
        testId="team-performance-teams"
        title={t("analytics.team.teams.title")}
        note={
          teams.length > 0 ? (
            <Count value={teams.length} locale={locale} />
          ) : null
        }
      >
        {teams.length === 0 ? (
          <div className="bg-card flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border px-4 py-3">
            <p className="text-muted-foreground text-sm">
              {t("analytics.team.teams.empty")}
            </p>
            {teamsHref ? (
              <Button
                variant="outline"
                nativeButton={false}
                render={<TurboLink href={teamsHref} />}
              >
                {t("analytics.team.teams.create")}
              </Button>
            ) : null}
          </div>
        ) : (
          <PerformanceTable
            t={t}
            locale={locale}
            title={t("analytics.team.teams.title")}
            nameLabel={t("analytics.team.teams.name")}
            rows={teams}
          />
        )}
      </Section>
      <Disclosure label={t("analytics.team.counting.title")}>
        <ul className="text-muted-foreground flex max-w-prose list-disc flex-col gap-1.5 ps-5 text-sm">
          {DEFINITIONS.map((key) => (
            <li key={key}>{t(`analytics.team.counting.${key}`)}</li>
          ))}
          <li>
            {t("analytics.team.counting.timeZone", {
              timeZone: formatTimeZone(report.range.timeZone, locale),
            })}
          </li>
        </ul>
      </Disclosure>
    </div>
  );
}

function Count({ value, locale }: { value: number; locale: string }) {
  return (
    <span className="text-muted-foreground ms-1 text-sm tabular-nums">
      {formatCount(value, locale)}
    </span>
  );
}

type PerformanceResult =
  | { ok: true; report: Performance }
  | { ok: false; invalidRange: boolean };

async function loadPerformance(
  organizationId: string,
  { from, to }: TeamRange,
): Promise<PerformanceResult> {
  try {
    const res = await api.organizations[":id"].overview.performance.$get({
      param: { id: organizationId },
      query: { from, to },
    });
    if (res.ok) return { ok: true, report: await res.json() };
    return { ok: false, invalidRange: res.status === 422 };
  } catch {
    return { ok: false, invalidRange: false };
  }
}
