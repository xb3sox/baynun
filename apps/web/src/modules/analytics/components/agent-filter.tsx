"use client";

import { useParams, useRouter } from "next/navigation";
import { useId } from "react";

import { localizeHref } from "@workspace/i18n";

export interface AgentFilterOption {
  readonly value: string;
  readonly label: string;
  /** Href of the Analytics page for this choice (kept in the page's locale). */
  readonly href: string;
}

/**
 * Analytics agent filter (issue #105): a native select whose choice is a
 * URL, so the period and the agent stay in the address bar and the page is
 * rendered on the server. Also the resolution rate's channel filter (#607).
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
      <select
        id={selectId}
        data-testid={testId}
        value={options.find((option) => option.value === value)?.href ?? ""}
        onChange={(event) =>
          router.push(localizeHref(event.target.value, locale))
        }
        className="border-input bg-background h-9 max-w-48 rounded-md border px-2 text-sm"
      >
        {options.map((option) => (
          <option key={option.value} value={option.href}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
