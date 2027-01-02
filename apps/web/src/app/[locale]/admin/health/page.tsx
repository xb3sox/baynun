import { Suspense } from "react";

import { getHealthResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { cn } from "@workspace/ui";

import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { HealthView } from "~/modules/admin/health/health-view";
import { ScoreHelp } from "~/modules/admin/health/score-help";
import {
  ACTION_BESIDE_TITLE,
  CARD_SKELETON,
} from "~/modules/admin/users/table/phone";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { Bone, RecordsSkeleton } from "~/modules/common/states/skeletons";

export const generateMetadata = getMetadata({
  title: "admin:health.header.title",
  description: "admin:health.header.description",
});

const LEVELS = ["at_risk", "watch", "healthy"] as const;

export default async function HealthPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ t }, { level }] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    props.searchParams,
  ]);
  const selected = LEVELS.find((entry) => entry === level) ?? null;

  const report = handle(api.admin.health.$get, {
    schema: getHealthResponseSchema,
  })({ query: selected ? { level: selected } : {} });
  const rules = report.then(({ levelBelow, weights }) => ({
    levelBelow,
    weights,
  }));

  return (
    <>
      <PageHeader
        className={cn("w-full", ACTION_BESIDE_TITLE)}
        title={t("admin:health.header.title")}
        description={t("admin:health.header.description")}
        actions={
          <Suspense
            fallback={<Bone className="m-3 size-5 sm:m-0 sm:h-9 sm:w-36" />}
          >
            <ScoreHelp promise={rules} />
          </Suspense>
        }
      />
      <Suspense
        fallback={
          <div role="status" className="flex w-full flex-col gap-4">
            <span className="sr-only">{t("common:loading")}</span>
            <Bone className="h-9 w-88 max-sm:h-12 max-sm:w-full" />
            <RecordsSkeleton
              className={CARD_SKELETON}
              columns="minmax(0,1fr) 10rem minmax(0,2fr)"
              cells={3}
            />
          </div>
        }
      >
        <HealthView level={selected} promise={report} />
      </Suspense>
    </>
  );
}
