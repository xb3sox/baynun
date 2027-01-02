"use client";

import { useTranslation } from "@workspace/i18n";

import { ListToolbar } from "~/modules/common/records/list-toolbar";

import { SOURCE_KINDS, sourceOrigin } from "../lib/knowledge";
import { SOURCE_STATES } from "../lib/knowledge-state";

import type { KnowledgeSource } from "../lib/knowledge-api";
import type { FilterValue } from "@workspace/ui-web/filter-menu";

/** Search, the Type and Status filters, and beside them the page's button. */
export function KnowledgeToolbar({
  sources,
  matchCount,
  search,
  onSearchChange,
  filters,
  onFiltersChange,
  onClear,
  children,
}: {
  sources: readonly KnowledgeSource[];
  /** How many are left in the list, for a screen reader. */
  matchCount: number;
  search: string;
  onSearchChange: (search: string) => void;
  filters: FilterValue;
  onFiltersChange: (filters: FilterValue) => void;
  onClear: () => void;
  /** The button. */
  children: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <div className="flex items-start gap-2">
        <ListToolbar
          className="min-w-0 flex-1"
          search={{
            value: search,
            onChange: onSearchChange,
            label: t("agents.sources.filter.searchLabel"),
          }}
          groups={[
            {
              key: "origin",
              label: t("agents.sources.filter.typeLabel"),
              anyLabel: t("agents.sources.filter.all"),
              // The four kinds, and an app's name once it is in the list.
              options: [
                ...new Set([...SOURCE_KINDS, ...sources.map(sourceOrigin)]),
              ].map((value) => ({
                value,
                label: t(`agents.sources.kind.${value}`),
              })),
            },
            {
              key: "state",
              label: t("agents.sources.filter.statusLabel"),
              multiple: true,
              options: SOURCE_STATES.map((value) => ({
                value,
                label: t(`agents.sources.status.${value}`),
              })),
            },
          ]}
          filters={filters}
          onFiltersChange={onFiltersChange}
          onClear={onClear}
        />
        {children}
      </div>
      <p role="status" className="sr-only">
        {t("agents.sources.list.count", {
          count: matchCount,
          formatted: matchCount,
        })}
      </p>
    </>
  );
}
