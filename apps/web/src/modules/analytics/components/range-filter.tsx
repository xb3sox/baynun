"use client";

import { useParams, useRouter } from "next/navigation";
import { useState } from "react";

import { localizeHref, useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DateRangePicker } from "@workspace/ui-web/date-range-picker";

/**
 * Team performance date range (issue #519): days in the workspace's time
 * zone, kept in the address bar (`?from=&to=`) so the page renders on the
 * server. The picked range applies on Apply; a cleared one goes back to the
 * default (the last 30 days).
 */
export function RangeFilter({
  path,
  from,
  to,
}: {
  /** The page's own path, without a query. */
  path: string;
  from: string;
  to: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const router = useRouter();
  const { locale } = useParams<{ locale?: string }>();
  const [range, setRange] = useState({ from, to });
  const changed = range.from !== from || range.to !== to;
  const complete = Boolean(range.from && range.to) || !range.from;

  return (
    <form
      className="flex w-full items-center gap-2 sm:w-auto"
      onSubmit={(event) => {
        event.preventDefault();
        const query = range.from
          ? `?${new URLSearchParams(range).toString()}`
          : "";
        router.push(localizeHref(`${path}${query}`, locale));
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
        className="min-w-0 flex-1 sm:w-64 sm:flex-none"
      />
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={!changed || !complete}
        data-testid="team-performance-apply"
      >
        {t("analytics.team.apply")}
      </Button>
    </form>
  );
}
