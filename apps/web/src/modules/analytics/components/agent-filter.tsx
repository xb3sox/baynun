"use client";

import { useParams, useRouter } from "next/navigation";
import { useId } from "react";

import { localizeHref } from "@workspace/i18n";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";

export interface AgentFilterOption {
  readonly value: string;
  readonly label: string;
  /** Href of the Analytics page for this choice (kept in the page's locale). */
  readonly href: string;
}

/**
 * Analytics agent filter (issue #105): the shared Select (#271, as on the
 * leads list) whose choice is a URL, so the period and the agent stay in the
 * address bar and the page is rendered on the server. Also the resolution
 * rate's channel filter (#607).
 */
export function AgentFilter({
  label,
  value,
  options,
  testId = "analytics-agent-filter",
}: {
  label: string;
  value: string;
  options: readonly AgentFilterOption[];
  testId?: string;
}) {
  const router = useRouter();
  const { locale } = useParams<{ locale?: string }>();
  const selectId = useId();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={selectId} className="text-muted-foreground text-sm">
        {label}
      </label>
      <Select
        items={options.map((option) => ({
          value: option.value,
          label: option.label,
        }))}
        value={value}
        onValueChange={(next) => {
          const href = options.find((option) => option.value === next)?.href;
          if (href) router.push(localizeHref(href, locale));
        }}
      >
        <SelectTrigger
          id={selectId}
          size="sm"
          data-testid={testId}
          className="max-w-48 min-w-36"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start">
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
