"use client";

import { useParams, useRouter } from "next/navigation";
import { startTransition, useOptimistic } from "react";

import { localizeHref } from "@workspace/i18n";
import { cn } from "@workspace/ui";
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
 * Analytics agent filter (issue #105): the shared Select (#271) whose choice
 * is a URL, so the period and the agent stay in the address bar and the page
 * is rendered on the server. Also the channel filter of how conversations
 * ended (#607). Its first choice ("All agents") says what it filters.
 */
export function AgentFilter({
  label,
  value,
  options,
  testId = "analytics-agent-filter",
  className,
}: {
  /** For screen readers. */
  label: string;
  value: string;
  options: readonly AgentFilterOption[];
  testId?: string;
  className?: string;
}) {
  const router = useRouter();
  const { locale } = useParams<{ locale?: string }>();
  // The choice shows at once, not when its numbers have arrived.
  const [shown, setShown] = useOptimistic(value);
  return (
    <Select
      items={options.map((option) => ({
        value: option.value,
        label: option.label,
      }))}
      value={shown}
      onValueChange={(next) => {
        const chosen = options.find((option) => option.value === next);
        if (!chosen) return;
        startTransition(() => {
          setShown(chosen.value);
          router.push(localizeHref(chosen.href, locale), { scroll: false });
        });
      }}
    >
      <SelectTrigger
        aria-label={label}
        data-testid={testId}
        className={cn("min-w-36 md:max-w-60", className)}
      >
        <SelectValue className="min-w-0 truncate" />
      </SelectTrigger>
      <SelectContent align="start">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <bdi>{option.label}</bdi>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
