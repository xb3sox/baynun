"use client";

import Link from "next/link";

import { useTranslation } from "@workspace/i18n";
import { helpCenterPath } from "@workspace/shared/utils";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";

import { SYNC_SCHEDULES, toSyncSchedule } from "../lib/knowledge";

import type { SyncSchedule } from "../lib/knowledge";
import type { KnowledgeSource } from "../lib/knowledge-api";

/**
 * How often a website is read again. Plans without scheduled re-sync see it
 * locked on its value with an upgrade hint; the API enforces both the plan
 * and the role.
 */
export function ScheduleField({
  source,
  canSchedule,
  canSync,
  billingHref,
  isSaving,
  onChange,
}: {
  source: KnowledgeSource;
  canSchedule: boolean | undefined;
  canSync: boolean;
  billingHref: string;
  isSaving: boolean;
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
  const isLocked = canSchedule === false && canSync;

  return (
    <SettingRow
      label={<span id={labelId}>{t("agents.sources.schedule.label")}</span>}
      descriptionId={hintId}
      description={
        isLocked ? (
          <>
            {t("agents.sources.schedule.upgradeHint")}{" "}
            <Link href={billingHref} className={TEXT_LINK}>
              {t("agents.sources.schedule.plans")}
            </Link>
          </>
        ) : undefined
      }
    >
      {canSync ? (
        <Select
          items={items}
          value={value}
          disabled={canSchedule !== true || isSaving}
          onValueChange={(next) => {
            const schedule = toSyncSchedule(next);
            if (next && schedule !== value) onChange(source, schedule);
          }}
        >
          <SelectTrigger
            aria-labelledby={labelId}
            aria-describedby={isLocked ? hintId : undefined}
          >
            <SelectValue />
            {isSaving && <Spinner aria-hidden className="size-3.5" />}
          </SelectTrigger>
          <SelectContent align="end">
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="text-sm">{t(`agents.sources.schedule.${value}`)}</span>
      )}
    </SettingRow>
  );
}

/**
 * Whether a pasted article or Q&A set is shown in the workspace help center
 * (#520), with a link to its public page. Roles that may sync knowledge
 * publish and hide it; the API enforces the role too.
 */
export function HelpCenterField({
  source,
  workspaceSlug,
  canSync,
  isSaving,
  onChange,
}: {
  source: KnowledgeSource;
  workspaceSlug: string | undefined;
  canSync: boolean;
  isSaving: boolean;
  onChange: (source: KnowledgeSource, published: boolean) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const isPublished = Boolean(source.publishedAt && source.publicSlug);
  const href =
    isPublished && workspaceSlug && source.publicSlug
      ? `/${i18n.language}${helpCenterPath(workspaceSlug, source.publicSlug)}`
      : null;
  // A published source that is no longer publishable (e.g. being re-read)
  // can still be hidden.
  const canToggle = canSync && (isPublished || source.publishable === true);
  const id = `source-publish-${source.id}`;
  const link = href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      className={cn(TEXT_LINK, "inline-flex items-center gap-1")}
    >
      {t("agents.sources.publish.view")}
      <Icons.ArrowUpRight aria-hidden className="size-3.5 rtl:-scale-x-100" />
    </a>
  ) : null;

  if (!canToggle) {
    return isPublished ? (
      <SettingRow label={t("agents.sources.publish.published")}>
        {link}
      </SettingRow>
    ) : null;
  }
  return (
    <SettingRow
      label={t("agents.sources.publish.toggle")}
      htmlFor={id}
      descriptionId={`${id}-hint`}
      description={
        <>
          {t("agents.sources.publish.toggleHint")} {link}
        </>
      }
    >
      {isSaving ? <Spinner aria-hidden className="size-3.5" /> : null}
      <Switch
        id={id}
        checked={isPublished}
        disabled={isSaving}
        aria-describedby={`${id}-hint`}
        onCheckedChange={(checked) => onChange(source, checked)}
      />
    </SettingRow>
  );
}

const TEXT_LINK =
  "text-primary focus-visible:outline-ring rounded-sm font-medium underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2";
