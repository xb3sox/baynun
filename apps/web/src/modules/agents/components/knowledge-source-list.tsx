"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";

import { formatDateTime } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { sourceKind, sourceTitle } from "../lib/knowledge";
import { hasNoText } from "../lib/knowledge-state";
import { SOURCE_COLUMNS } from "./knowledge-skeleton";
import {
  SourceIcon,
  SourceStatus,
  useSourceWords,
} from "./knowledge-source-parts";

import type { KnowledgeSource } from "../lib/knowledge-api";
import type { SourceDescription } from "../lib/knowledge-state";

export interface DescribedRow {
  readonly source: KnowledgeSource;
  readonly description: SourceDescription;
}

interface RowHandlers {
  /** Opens the source's sheet. */
  readonly onOpen: (source: KnowledgeSource) => void;
  /** Reads it again: after a failure, or to get a website's current text. */
  readonly onRetry: (source: KnowledgeSource) => void;
  /** The way out for a scan; undefined for who may not add a source. */
  readonly onPasteText: (() => void) | undefined;
  readonly onEdit: (source: KnowledgeSource) => void;
  readonly onDelete: (source: KnowledgeSource) => void;
}

/** The row of a source, so its sheet can hand the focus back. */
export const sourceRowId = (id: string) => `source-${id}`;

export function KnowledgeSourceList({
  rows,
  ...handlers
}: RowHandlers & { readonly rows: readonly DescribedRow[] }) {
  const { t } = useTranslation("dashboard");
  return (
    <RecordList
      aria-label={t("agents.sources.list.label")}
      columns={SOURCE_COLUMNS}
      isLastAtEnd
      headers={[
        t("agents.sources.columns.source"),
        t("agents.sources.columns.status"),
        t("agents.sources.columns.updated"),
      ]}
    >
      {rows.map((row) => (
        <SourceRow key={row.source.id} {...row} {...handlers} />
      ))}
    </RecordList>
  );
}

function SourceRow({
  source,
  description: { state, problem, actions },
  onOpen,
  onRetry,
  onPasteText,
  onEdit,
  onDelete,
}: DescribedRow & RowHandlers) {
  const { t, i18n } = useTranslation(["dashboard", "common"]);
  const words = useSourceWords();
  const kind = sourceKind(source.type);
  const name = sourceTitle(source);
  // A website is as old as its last reading; anything else, as its adding.
  // `updatedAt` moves on any edit, so it is not used.
  const updated = source.lastSyncedAt ?? source.createdAt;
  const isFailed = problem?.kind === "failed";
  const pasteText = hasNoText(problem) ? onPasteText : undefined;
  const facts = [
    words.origin(source),
    ...(problem
      ? [words.short(problem)]
      : [
          kind === "file" ? words.size(source) : words.pages(source),
          source.publishedAt ? t("agents.sources.publish.published") : null,
        ]),
  ].filter((fact): fact is string => fact !== null);

  return (
    <RecordRow className="max-md:min-h-16 md:min-h-14">
      <div className="flex min-w-0 items-start gap-3">
        <SourceIcon source={source} />
        <div className="flex min-w-0 flex-1 flex-col">
          <RecordLink
            id={sourceRowId(source.id)}
            // Its own width and direction, so a long name loses its end.
            dir={kind === "url" ? "ltr" : "auto"}
            title={source.name}
            className="w-fit"
            render={
              <button type="button" onClick={() => onOpen(source)}>
                {name}
              </button>
            }
          />
          <div
            className={cn(
              "text-muted-foreground text-[0.8125rem]",
              // What is wrong is never cut to half a sentence.
              problem ? "line-clamp-2" : "truncate",
            )}
          >
            <span className="text-foreground md:hidden">
              <SourceStatus state={state} />
              <span className="text-muted-foreground"> · </span>
            </span>
            {facts.join(" · ")}
          </div>
          {isFailed && actions.retry ? (
            <Button
              variant="outline"
              size="sm"
              className="relative z-1 mt-2 mb-1 w-fit"
              onClick={() => (pasteText ? pasteText() : onRetry(source))}
            >
              {pasteText
                ? t("agents.sources.health.unreadable.action.url")
                : t("agents.sources.list.retry")}
            </Button>
          ) : null}
        </div>
      </div>
      <RecordCell
        label={t("agents.sources.columns.status")}
        className="text-foreground"
      >
        <SourceStatus state={state} />
      </RecordCell>
      <RecordCell
        phone="end"
        className="whitespace-nowrap tabular-nums max-md:self-start max-md:text-[0.8125rem] max-md:leading-5"
      >
        <time dateTime={updated} title={formatDateTime(updated, i18n.language)}>
          <span className="sr-only">
            {t("agents.sources.columns.updated")}:{" "}
          </span>
          <span className="inline-block first-letter:uppercase">
            {formatRelativeTime(updated, i18n.language)}
          </span>
        </time>
      </RecordCell>
      {/* On a phone the row opens the source, and its sheet has the actions. */}
      <RecordActions className="max-md:hidden">
        {Object.values(actions).some(Boolean) ? (
          <RowMenu name={name}>
            {actions.retry || actions.refresh ? (
              <DropdownMenuItem onClick={() => onRetry(source)}>
                <Icons.RotateCcw aria-hidden />
                {actions.retry
                  ? t("agents.sources.list.retry")
                  : t("agents.sources.list.refreshNow")}
              </DropdownMenuItem>
            ) : null}
            {actions.edit ? (
              <DropdownMenuItem
                aria-label={t("agents.sources.list.edit", {
                  name,
                })}
                onClick={() => onEdit(source)}
              >
                <Icons.Pencil aria-hidden />
                {t("common:edit")}
              </DropdownMenuItem>
            ) : null}
            {actions.remove ? (
              <>
                {actions.retry || actions.refresh || actions.edit ? (
                  <DropdownMenuSeparator />
                ) : null}
                <DropdownMenuItem
                  variant="destructive"
                  aria-label={t("agents.sources.list.delete", {
                    name,
                  })}
                  onClick={() => onDelete(source)}
                >
                  <Icons.Trash aria-hidden />
                  {t("agents.sources.delete.confirm")}
                </DropdownMenuItem>
              </>
            ) : null}
          </RowMenu>
        ) : null}
      </RecordActions>
    </RecordRow>
  );
}
