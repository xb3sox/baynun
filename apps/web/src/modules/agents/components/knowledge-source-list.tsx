"use client";

import { useEffect, useState } from "react";

import { MemberRole } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { helpCenterPath } from "@workspace/shared/utils";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";

import { authClient } from "~/lib/auth/client";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { useReasonText } from "../hooks/use-reason-text";
import {
  formatBytes,
  isSchedulableSource,
  isStalled,
  lastRefreshFailure,
  nextRefresh,
  sourceKind,
  sourceStatus,
  SYNC_SCHEDULES,
  toSyncSchedule,
} from "../lib/knowledge";

import type { SourceKind, SyncSchedule } from "../lib/knowledge";
import type { KnowledgeSource } from "../lib/knowledge-api";

const KIND_ICONS: Record<SourceKind, (typeof Icons)[keyof typeof Icons]> = {
  file: Icons.FileText,
  url: Icons.Globe2,
  text: Icons.StickyNote,
  qa: Icons.MessageCircleQuestion,
};

function metaNumber(source: KnowledgeSource, key: string): number | null {
  const value = source.metadata?.[key];
  return typeof value === "number" ? value : null;
}

/** One card per source on a phone; the same markup lays out as a row from `sm`. */
export function KnowledgeSourceList({
  sources,
  now,
  retryingIds,
  canSchedule,
  savingScheduleIds,
  onScheduleChange,
  publishingIds,
  onPublishChange,
  onRetry,
  onEdit,
  onDelete,
}: {
  sources: readonly KnowledgeSource[];
  /** When the list was last fetched, to tell a stuck source from a live one. */
  now: number;
  retryingIds: ReadonlySet<string>;
  /**
   * The plan's `allowScheduledResync`; undefined while it loads or when it
   * failed to load, so only a plan that lacks it shows the upgrade hint.
   */
  canSchedule: boolean | undefined;
  savingScheduleIds: ReadonlySet<string>;
  onScheduleChange: (source: KnowledgeSource, schedule: SyncSchedule) => void;
  /** Sources whose help center visibility is being saved. */
  publishingIds: ReadonlySet<string>;
  /** Shows the source in the workspace help center, or hides it. */
  onPublishChange: (source: KnowledgeSource, published: boolean) => void;
  onRetry: (source: KnowledgeSource) => void;
  /** Opens a ready Q&A set's pairs for editing. */
  onEdit: (source: KnowledgeSource) => void;
  onDelete: (source: KnowledgeSource) => void;
}) {
  // The fetch time stops while the list is idle; the next refresh is compared
  // against a clock that keeps moving, so a passed time turns into "pending".
  const clock = useClock();
  return (
    <ul className="flex flex-col gap-2">
      {sources.map((source) => (
        <SourceRow
          key={source.id}
          source={source}
          now={now}
          clock={clock}
          retrying={retryingIds.has(source.id)}
          canSchedule={canSchedule}
          savingSchedule={savingScheduleIds.has(source.id)}
          onScheduleChange={onScheduleChange}
          publishing={publishingIds.has(source.id)}
          onPublishChange={onPublishChange}
          onRetry={onRetry}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );
}

function SourceRow({
  source,
  now,
  clock,
  retrying,
  canSchedule,
  savingSchedule,
  onScheduleChange,
  publishing,
  onPublishChange,
  onRetry,
  onEdit,
  onDelete,
}: {
  source: KnowledgeSource;
  now: number;
  /** The current time, kept moving while the page is open. */
  clock: number;
  retrying: boolean;
  canSchedule: boolean | undefined;
  savingSchedule: boolean;
  onScheduleChange: (source: KnowledgeSource, schedule: SyncSchedule) => void;
  publishing: boolean;
  onPublishChange: (source: KnowledgeSource, published: boolean) => void;
  onRetry: (source: KnowledgeSource) => void;
  onEdit: (source: KnowledgeSource) => void;
  onDelete: (source: KnowledgeSource) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const reasonText = useReasonText();
  const { activeMember, activeOrganization } = useActiveOrganization();
  const [showReason, setShowReason] = useState(false);
  const kind = sourceKind(source.type);
  const Icon = KIND_ICONS[kind];
  const status = retrying ? "processing" : sourceStatus(source.status);
  const stalled = !retrying && isStalled(source, now);
  const refreshFailure = retrying ? null : lastRefreshFailure(source);
  // The API enforces these too; hiding them spares a refusal on click.
  const role = activeMember?.role ?? MemberRole.MEMBER;
  const can = (action: "create" | "sync" | "delete") =>
    authClient.organization.checkRolePermission({
      permissions: { knowledge: [action] },
      role,
    });
  // Only an uploaded file or a website can be read again; text and Q&A content
  // is not kept, so those are added again instead.
  // The API refuses to process a source that claims to be indexing, so a stuck
  // one is only offered when it never started.
  // Retrying re-processes the source, which the API treats as creating it.
  // A page or file imported from a connector (#513) is read again too.
  const isRereadable =
    kind === "file" || kind === "url" || isSchedulableSource(source);
  const canRetry =
    can("create") &&
    isRereadable &&
    !retrying &&
    (status === "failed" ||
      refreshFailure !== null ||
      (stalled && source.status === "pending"));
  // A healthy website can be read again on demand: its current text keeps
  // answering until the new reading is saved.
  const canRefresh =
    can("create") && kind === "url" && status === "ready" && !canRetry;
  // Editing a Q&A set and changing a schedule both need knowledge sync.
  const canSync = can("sync");
  // A Q&A set's pairs are read back from its chunks, so only a ready one.
  // Saving is a resync, so only roles that may sync knowledge see Edit.
  const canEdit = kind === "qa" && status === "ready" && canSync;
  const canDelete = can("delete");
  const refresh = nextRefresh(source.nextSyncAt, clock);
  const sizeBytes = metaNumber(source, "sizeBytes");
  const pages = metaNumber(source, "pagesCount");
  const isTechnical = kind === "file" || kind === "url";

  const details = [
    t(`agents.sources.kind.${kind}`),
    kind === "url" && pages !== null
      ? t("agents.sources.list.pages", { count: pages })
      : null,
    sizeBytes !== null && kind !== "url"
      ? formatBytes(sizeBytes, i18n.language)
      : null,
    status === "ready"
      ? t("agents.sources.list.chunks", { count: source.totalChunks })
      : null,
    t("agents.sources.list.added", {
      time: sourceTime(i18n.language).format(new Date(source.createdAt)),
    }),
    // A website is read again on its schedule; its last reading is what the
    // agent answers from. updatedAt moves on any edit, so it is not used.
    kind === "url" && status === "ready" && source.lastSyncedAt
      ? t("agents.sources.list.lastSync", {
          time: sourceTime(i18n.language).format(new Date(source.lastSyncedAt)),
        })
      : null,
    // A due or overdue run (e.g. skipped for the spend cap) is never shown
    // with a time in the past.
    refresh?.kind === "at"
      ? t("agents.sources.list.nextSync", {
          time: sourceTime(i18n.language).format(refresh.time),
        })
      : refresh?.kind === "pending"
        ? t("agents.sources.list.nextSyncPending")
        : null,
  ].filter((part): part is string => part !== null);

  return (
    <li className="bg-muted/60 flex flex-wrap items-start gap-3 rounded-xl p-4">
      <span className="bg-accent text-accent-foreground flex size-9 shrink-0 items-center justify-center rounded-lg">
        <Icon aria-hidden className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {/* `dir` on the truncating box, so the ellipsis cuts the end of the name, not its start. */}
          <p
            dir={isTechnical ? "ltr" : "auto"}
            className="min-w-0 truncate font-medium"
          >
            {source.name}
          </p>
          <StatusBadge status={status} />
        </div>
        <p className="text-muted-foreground text-xs">
          {details.map((part, index) => (
            <span key={index}>
              {index > 0 && " · "}
              {part}
            </span>
          ))}
        </p>
        {isSchedulableSource(source) && (
          <ScheduleField
            source={source}
            canSchedule={canSchedule}
            canSync={canSync}
            saving={savingSchedule}
            onChange={onScheduleChange}
          />
        )}
        {(source.publishable === true || Boolean(source.publishedAt)) && (
          <HelpCenterField
            source={source}
            workspaceSlug={activeOrganization?.slug}
            locale={i18n.language}
            canPublish={canSync}
            saving={publishing}
            onChange={onPublishChange}
          />
        )}
        {stalled && (
          <p className="text-muted-foreground text-xs">
            {t("agents.sources.list.stalled")}
          </p>
        )}
        {refreshFailure && (
          <p className="text-destructive text-xs">
            {t("agents.sources.list.refreshFailed")}
          </p>
        )}
        {(status === "failed" || refreshFailure) && (
          <div className="text-xs">
            <button
              type="button"
              aria-expanded={showReason}
              className="text-primary focus-visible:outline-ring inline-flex min-h-6 min-w-6 items-center rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
              onClick={() => setShowReason((value) => !value)}
            >
              {showReason
                ? t("agents.sources.list.hideReason")
                : t("agents.sources.list.showReason")}
            </button>
            {showReason && (
              <p className="text-muted-foreground mt-1 break-words" dir="auto">
                {reasonText(refreshFailure?.reason ?? source.lastError) ||
                  t("agents.sources.list.noReason")}
              </p>
            )}
            {status === "failed" && !isRereadable && (
              <p className="text-muted-foreground mt-1">
                {t("agents.sources.list.addAgain")}
              </p>
            )}
          </div>
        )}
      </div>
      <div
        className={cn(
          "flex shrink-0 gap-1 sm:ms-2",
          // On a phone a labelled button leaves the text too little room.
          (canRetry || canRefresh) && "w-full justify-end sm:w-auto",
        )}
      >
        {(canRetry || canRefresh) && (
          <Button size="sm" variant="outline" onClick={() => onRetry(source)}>
            {canRetry
              ? t("agents.sources.list.retry")
              : t("agents.sources.list.refreshNow")}
          </Button>
        )}
        {canEdit && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("agents.sources.list.edit", { name: source.name })}
            onClick={() => onEdit(source)}
          >
            <Icons.Pencil />
          </Button>
        )}
        {canDelete && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("agents.sources.list.delete", { name: source.name })}
            disabled={retrying}
            onClick={() => onDelete(source)}
          >
            <Icons.Trash />
          </Button>
        )}
      </div>
    </li>
  );
}

/** The current time, updated every minute. */
function useClock(): number {
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return clock;
}

const CLOCK_TICK_MS = 60_000;

/**
 * How often a website is read again. Plans without scheduled re-sync see it
 * locked on its value with an upgrade hint; the API enforces both the plan
 * and the role.
 */
function ScheduleField({
  source,
  canSchedule,
  canSync,
  saving,
  onChange,
}: {
  source: KnowledgeSource;
  canSchedule: boolean | undefined;
  canSync: boolean;
  saving: boolean;
  onChange: (source: KnowledgeSource, schedule: SyncSchedule) => void;
}) {
  const { t } = useTranslation("dashboard");
  const value = toSyncSchedule(source.syncSchedule);
  const items = SYNC_SCHEDULES.map((schedule) => ({
    value: schedule,
    label: t(`agents.sources.schedule.${schedule}`),
  }));
  const labelId = `source-schedule-${source.id}-label`;
  const hintId = `source-schedule-${source.id}-hint`;
  const isLocked = canSchedule === false;

  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span id={labelId} className="text-muted-foreground">
          {t("agents.sources.schedule.label")}
        </span>
        <Select
          items={items}
          value={value}
          disabled={canSchedule !== true || !canSync || saving}
          onValueChange={(next) => {
            const schedule = toSyncSchedule(next);
            if (next && schedule !== value) onChange(source, schedule);
          }}
        >
          <SelectTrigger
            size="sm"
            aria-labelledby={labelId}
            aria-describedby={isLocked ? hintId : undefined}
          >
            <SelectValue />
            {saving && <Spinner aria-hidden className="size-3" />}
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
      {isLocked && (
        <p id={hintId} className="text-muted-foreground">
          {t("agents.sources.schedule.upgradeHint")}
        </p>
      )}
    </div>
  );
}

/**
 * Whether a pasted article or Q&A set is shown in the workspace help center
 * (#520), with a link to its public page. Roles that may sync knowledge
 * publish and hide it; the API enforces the role too.
 */
function HelpCenterField({
  source,
  workspaceSlug,
  locale,
  canPublish,
  saving,
  onChange,
}: {
  source: KnowledgeSource;
  workspaceSlug: string | undefined;
  locale: string;
  canPublish: boolean;
  saving: boolean;
  onChange: (source: KnowledgeSource, published: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const isPublished = Boolean(source.publishedAt && source.publicSlug);
  const href =
    isPublished && workspaceSlug && source.publicSlug
      ? `/${locale}${helpCenterPath(workspaceSlug, source.publicSlug)}`
      : null;
  // A published source that is no longer publishable (e.g. being re-read)
  // can still be hidden.
  const canToggle = canPublish && (isPublished || source.publishable === true);

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {isPublished && (
        <Badge variant="secondary">
          <Icons.LifeBuoy aria-hidden />
          {t("agents.sources.publish.published")}
        </Badge>
      )}
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener"
          className="text-primary focus-visible:outline-ring inline-flex min-h-6 items-center gap-1 rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {t("agents.sources.publish.view")}
          <Icons.ArrowUpRight aria-hidden className="size-3 rtl:-scale-x-100" />
        </a>
      )}
      {canToggle && (
        <Button
          size="sm"
          variant="outline"
          disabled={saving}
          onClick={() => onChange(source, !isPublished)}
        >
          {saving && <Spinner aria-hidden className="size-3" />}
          {isPublished
            ? t("agents.sources.publish.unpublish")
            : t("agents.sources.publish.publish")}
        </Button>
      )}
    </div>
  );
}

function StatusBadge({
  status,
}: {
  status: "processing" | "ready" | "failed";
}) {
  const { t } = useTranslation("dashboard");
  if (status === "ready") {
    return (
      <Badge variant="success">
        <Icons.CircleCheck aria-hidden />
        {t("agents.sources.status.ready")}
      </Badge>
    );
  }
  if (status === "failed") {
    return (
      <Badge variant="destructive">
        <Icons.TriangleAlert aria-hidden />
        {t("agents.sources.status.failed")}
      </Badge>
    );
  }
  return (
    <Badge variant="secondary">
      <Spinner aria-hidden className="size-3" />
      {t("agents.sources.status.processing")}
    </Badge>
  );
}

export function DeleteSourceDialog({
  source,
  pending,
  onConfirm,
  onClose,
}: {
  source: KnowledgeSource | null;
  pending: boolean;
  onConfirm: (source: KnowledgeSource) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Dialog open={source !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("agents.sources.delete.title")}</DialogTitle>
          <DialogDescription>
            {t("agents.sources.delete.description")}{" "}
            <bdi dir="auto" className="text-foreground font-medium">
              {source?.name}
            </bdi>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            {t("agents.sources.delete.cancel")}
          </Button>
          <Button
            variant="destructive"
            disabled={pending}
            onClick={() => source && onConfirm(source)}
          >
            {pending ? <Spinner aria-hidden /> : <Icons.Trash />}
            {t("agents.sources.delete.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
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
