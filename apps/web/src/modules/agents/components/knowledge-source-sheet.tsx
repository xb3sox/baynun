"use client";

import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";

import {
  isSchedulableSource,
  nextRefresh,
  sourceKind,
  sourceTitle,
} from "../lib/knowledge";
import { hasNoText } from "../lib/knowledge-state";
import {
  metaNumber,
  SourceStatus,
  useSourceWords,
} from "./knowledge-source-parts";
import { SourceProblemNote } from "./knowledge-source-problem";
import { HelpCenterField, ScheduleField } from "./knowledge-source-settings";

import type { SourceTab, SyncSchedule } from "../lib/knowledge";
import type { KnowledgeSource } from "../lib/knowledge-api";
import type { SourceRights } from "../lib/knowledge-state";
import type { DescribedRow } from "./knowledge-source-list";

export interface SourceSheetProps {
  /** The source that is open, as the list describes it; null closes it. */
  readonly row: DescribedRow | null;
  readonly rights: SourceRights;
  /**
   * The plan's `allowScheduledResync`; undefined while it loads or when it
   * failed to load, so only a plan that lacks it shows the upgrade hint.
   */
  readonly canSchedule: boolean | undefined;
  readonly billingHref: string;
  readonly workspaceSlug: string | undefined;
  readonly isSavingSchedule: boolean;
  /** Its help center visibility is being saved. */
  readonly isPublishing: boolean;
  readonly onScheduleChange: (
    source: KnowledgeSource,
    schedule: SyncSchedule,
  ) => void;
  /** Shows the source in the workspace help center, or hides it. */
  readonly onPublishChange: (
    source: KnowledgeSource,
    published: boolean,
  ) => void;
  readonly onRetry: (source: KnowledgeSource) => void;
  readonly onEdit: (source: KnowledgeSource) => void;
  readonly onDelete: (source: KnowledgeSource) => void;
  /** The fix for a source that cannot be read: add it another way. */
  readonly onAdd: (tab: SourceTab) => void;
  /** Opens the source that this one repeats or contradicts. */
  readonly onOpenOther: (id: string) => void;
  readonly onClose: () => void;
  /** Where the focus goes when the sheet closes; false leaves it alone. */
  readonly finalFocus: () => HTMLElement | null | false;
  /** The question before deleting it: it sits over the sheet. */
  readonly children?: React.ReactNode;
}

/** Everything about one source: what is wrong first, then facts, then settings. */
export function KnowledgeSourceSheet({
  row,
  onClose,
  finalFocus,
  children,
  ...props
}: SourceSheetProps) {
  // While it slides out, the sheet keeps showing the source it had.
  const [shown, setShown] = useState(row);
  if (row && row !== shown) setShown(row);

  return (
    <Sheet open={row !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent size="sm" finalFocus={finalFocus}>
        {shown ? <SourceDetails {...props} row={row ?? shown} /> : null}
      </SheetContent>
      {children}
    </Sheet>
  );
}

function SourceDetails({
  row: { source, description },
  rights,
  canSchedule,
  billingHref,
  workspaceSlug,
  isSavingSchedule,
  isPublishing,
  onScheduleChange,
  onPublishChange,
  onRetry,
  onEdit,
  onDelete,
  onAdd,
  onOpenOther,
}: Omit<SourceSheetProps, "row" | "onClose" | "finalFocus" | "children"> & {
  row: DescribedRow;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const words = useSourceWords();
  const { state, problem, actions } = description;
  const again = actions.retry
    ? t("agents.sources.list.retry")
    : actions.refresh
      ? t("agents.sources.list.refreshNow")
      : null;
  // One filled button at most: what makes this source better.
  const isAgainMain =
    (actions.retry && !hasNoText(problem)) || problem?.kind === "refreshFailed";
  // Answers that are too short: the note above already offers to edit them.
  const isEditMain = actions.edit && problem?.kind !== "unreadable";
  const hasPage = source.publishable === true || Boolean(source.publishedAt);

  return (
    <>
      <SheetHeader>
        <SheetTitle className="line-clamp-3 wrap-anywhere">
          <bdi dir={sourceKind(source.type) === "url" ? "ltr" : "auto"}>
            {sourceTitle(source)}
          </bdi>
        </SheetTitle>
        <SheetDescription
          render={<div />}
          className="flex flex-wrap items-center gap-x-2"
        >
          {words.origin(source)}
          <span aria-hidden>·</span>
          <span className="text-foreground">
            <SourceStatus state={state} />
          </span>
        </SheetDescription>
      </SheetHeader>
      <SheetBody>
        {problem ? (
          <SourceProblemNote
            source={source}
            problem={problem}
            rights={rights}
            onAdd={onAdd}
            onEdit={onEdit}
            onOpenOther={onOpenOther}
          />
        ) : null}
        <SourceFacts source={source} isReady={source.status === "ready"} />
        {isSchedulableSource(source) || hasPage ? (
          <div className="flex flex-col border-t">
            {isSchedulableSource(source) ? (
              <ScheduleField
                source={source}
                canSchedule={canSchedule}
                canSync={rights.canSync}
                billingHref={billingHref}
                isSaving={isSavingSchedule}
                onChange={onScheduleChange}
              />
            ) : null}
            {hasPage ? (
              <HelpCenterField
                source={source}
                workspaceSlug={workspaceSlug}
                canSync={rights.canSync}
                isSaving={isPublishing}
                onChange={onPublishChange}
              />
            ) : null}
          </div>
        ) : null}
      </SheetBody>
      {again || isEditMain || actions.remove ? (
        // On a phone: two equal buttons, and Delete at the left in both
        // languages, away from the thumb.
        <SheetFooter className="flex-row justify-between border-t max-sm:*:flex-1">
          {actions.remove ? (
            <Button
              variant="ghost"
              className="text-destructive hover:bg-destructive/10 hover:text-destructive sm:-ms-3.5 max-sm:rtl:order-last"
              onClick={() => onDelete(source)}
            >
              <Icons.Trash aria-hidden />
              {t("agents.sources.delete.confirm")}
            </Button>
          ) : (
            <span />
          )}
          {again ? (
            <Button
              variant={isAgainMain ? "default" : "outline"}
              onClick={() => onRetry(source)}
            >
              <Icons.RotateCcw aria-hidden />
              {again}
            </Button>
          ) : isEditMain ? (
            <Button onClick={() => onEdit(source)}>
              <Icons.Pencil aria-hidden />
              {t("common:edit")}
            </Button>
          ) : null}
        </SheetFooter>
      ) : null}
    </>
  );
}

/** Facts that do not apply to this kind of source are left out. */
function SourceFacts({
  source,
  isReady,
}: {
  source: KnowledgeSource;
  isReady: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const words = useSourceWords();
  const clock = useClock();
  const refresh = nextRefresh(source.nextSyncAt, clock);
  const size = words.size(source);
  const pages = metaNumber(source, "pagesCount");
  const isWebsite = sourceKind(source.type) === "url";
  const time = (value: string | Date) =>
    sourceTime(i18n.language).format(new Date(value));

  return (
    <DetailList>
      {size ? (
        <DetailRow label={t("agents.sources.details.size")}>{size}</DetailRow>
      ) : null}
      {isWebsite && pages !== null ? (
        <DetailRow label={t("agents.sources.details.pages")}>
          {words.number.format(pages)}
        </DetailRow>
      ) : null}
      <DetailRow label={t("agents.sources.details.added")}>
        {time(source.createdAt)}
      </DetailRow>
      {/* The last reading is what the agent answers from. Only what is read
          again has one: updatedAt moves on any edit, so it is not used. */}
      {(isWebsite || isSchedulableSource(source)) &&
      isReady &&
      source.lastSyncedAt ? (
        <DetailRow label={t("agents.sources.details.lastRefresh")}>
          {time(source.lastSyncedAt)}
        </DetailRow>
      ) : null}
      {/* A due or overdue run (e.g. skipped for the spend cap) is never shown
          with a time in the past. */}
      {refresh ? (
        <DetailRow label={t("agents.sources.details.nextRefresh")}>
          {refresh.kind === "at"
            ? time(refresh.time)
            : t("agents.sources.details.waiting")}
        </DetailRow>
      ) : null}
    </DetailList>
  );
}

const CLOCK_TICK_MS = 60_000;

/**
 * The current time, updated every minute: the list's own fetch time stops
 * while it is idle, and a refresh that came due must turn into "waiting".
 */
function useClock(): number {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return clock;
}

/** "1 Dec 2026, 12:16" with the month as a word in both locales (#271): Arabic `dateStyle: "medium"` is all digits. */
const sourceTime = (locale: string) =>
  new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
