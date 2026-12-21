"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DateRangePicker } from "@workspace/ui-web/date-range-picker";
import { Label } from "@workspace/ui-web/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

const ALL = "all";

/** "All" plus one chip per status; the pressed chip is the active filter. */
export function StatusChips<T extends string>({
  statuses,
  value,
  onChange,
  label,
  labelOf,
}: {
  statuses: readonly T[];
  value: T | undefined;
  onChange: (value: T | undefined) => void;
  label: string;
  labelOf: (status: T) => string;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div
      role="group"
      aria-label={label}
      // Fades the inline end so a clipped chip reads as "scroll for more";
      // the end padding lets the last chip clear the fade once scrolled.
      className="-mx-1 flex gap-2 overflow-x-auto ps-1 pe-8 pb-1 ltr:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] rtl:[mask-image:linear-gradient(to_left,black_calc(100%-2rem),transparent)]"
    >
      <Button
        size="sm"
        variant={value === undefined ? "default" : "outline"}
        aria-pressed={value === undefined}
        onClick={() => onChange(undefined)}
      >
        {t("records.all")}
      </Button>
      {statuses.map((status) => (
        <Button
          key={status}
          size="sm"
          variant={value === status ? "default" : "outline"}
          aria-pressed={value === status}
          onClick={() => onChange(status)}
        >
          {labelOf(status)}
        </Button>
      ))}
    </div>
  );
}

export function AgentSelect({
  agents,
  value,
  onChange,
}: {
  agents: readonly { id: string; name: string }[];
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const { t } = useTranslation("dashboard");
  const items = [
    { value: ALL, label: t("records.allAgents") },
    ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
  ];
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor="records-agent-filter" className="text-xs">
        {t("records.agent")}
      </Label>
      <Select
        items={items}
        value={value ?? ALL}
        onValueChange={(next) =>
          onChange(!next || next === ALL ? undefined : next)
        }
      >
        <SelectTrigger id="records-agent-filter" className="w-full sm:w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function DateRangeFilter({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (next: { from: string; to: string }) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor="records-dates" className="text-xs">
        {t("records.dateRange")}
      </Label>
      <DateRangePicker
        id="records-dates"
        from={from}
        to={to}
        onChange={onChange}
        locale={i18n.language}
        label={t("records.dateRange")}
        placeholder={t("records.anyDate")}
        clearLabel={t("records.clearDates")}
        className="w-full sm:w-60"
      />
    </div>
  );
}
