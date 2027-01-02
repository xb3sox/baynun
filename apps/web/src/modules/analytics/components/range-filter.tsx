"use client";

import { useParams, useRouter } from "next/navigation";
import { useState } from "react";

import { localizeHref, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DateRangePicker } from "@workspace/ui-web/date-range-picker";

/**
 * Team performance date range (issue #519): days in the workspace's time
 * zone, kept in the address bar (`?from=&to=`) so the page renders on the
 * server. Each click in the calendar gives a whole range, so other days wait
 * for Apply, which is there only then. Cleared ones go back to the last 30.
 */
export function RangeFilter({
  path,
  from,
  to,
  className,
}: {
  /** The page's own path, without a query. */
  path: string;
  from: string;
  to: string;
  className?: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const router = useRouter();
  const { locale } = useParams<{ locale?: string }>();
  const [range, setRange] = useState({ from, to });
  const changed = range.from !== from || range.to !== to;
  const complete = Boolean(range.from && range.to) || !range.from;

  return (
    <form
      className={cn("flex min-w-0 items-center gap-2", className)}
      onSubmit={(event) => {
        event.preventDefault();
        const query = range.from
          ? `?${new URLSearchParams(range).toString()}`
          : "";
        router.push(localizeHref(`${path}${query}`, locale), {
          scroll: false,
        });
      }}
    >
      <DateRangePicker
        id="team-performance-range"
        from={range.from}
        to={range.to}
        onChange={setRange}
        locale={i18n.language}
        label={t("analytics.team.range")}
        placeholder={t("analytics.team.rangeDefault")}
        clearLabel={t("analytics.team.rangeReset")}
        className="min-w-0 flex-1 md:w-64 md:flex-none"
      />
      {changed && complete ? (
        <Button
          type="submit"
          variant="outline"
          data-testid="team-performance-apply"
        >
          {t("analytics.team.apply")}
        </Button>
      ) : null}
    </form>
  );
}
