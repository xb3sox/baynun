import { numberLocale } from "@workspace/i18n";
import { SegmentedLink, SegmentedLinks } from "@workspace/ui-web/segmented";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

import { HealthList } from "./health-list";

import type { GetHealthResponse } from "@workspace/api/schema";

const LEVELS = ["at_risk", "watch", "healthy"] as const;

/** Customer health (issue #586): the level filter, then the stores, riskiest first. */
export async function HealthView({
  level,
  promise,
}: {
  level: (typeof LEVELS)[number] | null;
  /** The page asks once: the header explains the same scores. */
  promise: Promise<GetHealthResponse>;
}) {
  const [{ t, i18n }, report] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    promise,
  ]);

  const number = new Intl.NumberFormat(numberLocale(i18n.language), {
    numberingSystem: "latn",
  });
  const views: {
    id: GetHealthResponse["rows"][number]["level"] | null;
    label: string;
    count: number;
  }[] = [
    { id: null, label: t("admin:health.all"), count: report.total },
    ...LEVELS.map((id) => ({
      id,
      label: t(`admin:health.levels.${id}`),
      count: report.levels[id],
    })),
  ];

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <SegmentedLinks
        label={t("admin:health.filter")}
        className="self-start max-sm:w-full"
      >
        {views.map((view) => (
          <SegmentedLink
            key={view.id ?? "all"}
            isCurrent={level === view.id}
            // Four views fit a phone with the number under its word.
            className="max-sm:flex-col max-sm:gap-0 max-sm:px-1 max-sm:py-1 max-sm:text-[0.8125rem]"
            render={
              <TurboLink
                href={
                  view.id
                    ? `${pathsConfig.admin.health.index}?level=${view.id}`
                    : pathsConfig.admin.health.index
                }
              />
            }
          >
            {view.label}
            <span className="text-muted-foreground tabular-nums">
              {number.format(view.count)}
            </span>
          </SegmentedLink>
        ))}
      </SegmentedLinks>
      <HealthList
        key={level ?? "all"}
        rows={report.rows}
        total={level ? report.levels[level] : report.total}
        isFiltered={level !== null}
      />
    </div>
  );
}
