import { getBillingPeriod } from "@workspace/billing";
import { formatDate, useTranslation } from "@workspace/i18n";
import { Progress } from "@workspace/ui-web/progress";

import type { Subscription } from "@workspace/billing";

interface BillingPeriodProgressProps {
  subscription: Subscription;
}

export const BillingPeriodProgress = ({
  subscription,
}: BillingPeriodProgressProps) => {
  const { t, i18n } = useTranslation(["common", "billing"]);

  const { progress, daysRemaining, trial, startsAt, endsAt } =
    getBillingPeriod(subscription);

  const label = trial ? t("trial.label") : t("currentBillingCycle");

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground tabular-nums">
          {t("daysRemaining", { count: daysRemaining })}
        </span>
      </div>
      <Progress
        aria-label={label}
        value={Math.min(Math.max(progress, 0), 100)}
        className="[&_[data-slot=progress-track]]:h-1.5"
      />
      <div className="text-muted-foreground flex items-center justify-between gap-4 text-[0.8125rem] tabular-nums">
        {[startsAt, endsAt].map((date, index) => (
          <span key={index}>
            {date ? formatDate(date, i18n.language) : null}
          </span>
        ))}
      </div>
    </div>
  );
};
