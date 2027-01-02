"use client";

import { catchError } from "next/error";

import { useTranslation } from "@workspace/i18n";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

/**
 * The chart's code is fetched after the page. When that fails, the chart says
 * so and the numbers around it stay, instead of the whole page giving way.
 */
export const ChartGuard = catchError(() => <ChartError />);

function ChartError() {
  const { t } = useTranslation("dashboard");
  // It stands in the chart's card: this slot drops the row's own box.
  return (
    <div data-slot="card">
      <LoadErrorRow
        title={t("analytics.chart.error")}
        retryLabel={t("analytics.error.retry")}
        // A failed import stays failed until the page itself loads again.
        onRetry={() => window.location.reload()}
      />
    </div>
  );
}
