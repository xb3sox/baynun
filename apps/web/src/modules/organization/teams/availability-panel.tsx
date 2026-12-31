"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Input } from "@workspace/ui-web/input";
import { RecordList, RecordRow } from "@workspace/ui-web/record-list";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { inbox, neverLoaded } from "~/modules/inbox/lib/api";
import { useErrorMessage } from "~/modules/inbox/lib/use-inbox-mutations";

import { cleanCapacity, MAX_CAPACITY, parseCapacity } from "../lib/capacity";
import { LoadingStatus } from "../members/loading-status";
import { MemberAvatar } from "../members/member-name";
import { LineBone } from "../members/people-table";
import { staffName, useRefreshTeams } from "./lib";

import type { Staff } from "./lib";

/** How long "Saved" stays beside the number. */
const SAVED_MS = 2500;
const INTRO = "text-muted-foreground max-w-prose text-pretty";
/** One loading row each. */
const NAME_WIDTHS = ["w-32", "w-24", "w-40", "w-28", "w-36"] as const;

/**
 * Who takes conversations now, and how many each: four columns on a wide
 * screen, two lines with the number at the end below it.
 */
function StaffList({
  isEditable,
  ...props
}: React.ComponentProps<"ul"> & { isEditable: boolean }) {
  const { t } = useTranslation("organization");
  return (
    <RecordList
      // Its own columns: the page is narrow until 1024 px, not 768.
      columns="var(--staff-columns)"
      className={cn(
        "[--staff-columns:minmax(0,1fr)_auto]",
        isEditable
          ? "lg:[--staff-columns:minmax(0,1fr)_7rem_10rem_8rem]"
          : "lg:[--staff-columns:minmax(0,1fr)_7rem_10rem_6rem]",
        "max-lg:[&>div]:hidden",
      )}
      headers={[
        t("teams.staff.member"),
        t("teams.staff.status"),
        t("teams.staff.open"),
        t("teams.staff.capacity"),
      ]}
      {...props}
    />
  );
}

export function AvailabilityPanel({
  organizationId,
  canManage,
  total,
}: {
  organizationId: string;
  canManage: boolean;
  /** How many people there are, as far as known. */
  total: number | undefined;
}) {
  const { t } = useTranslation(["organization", "dashboard"]);
  const query = useQuery(inbox.queries.teams(organizationId));

  if (neverLoaded(query)) {
    return (
      <LoadErrorRow
        title={t("teams.staff.loadError")}
        retryLabel={t("dashboard:records.retry")}
        onRetry={() => query.refetch()}
      />
    );
  }
  if (!query.data) {
    return (
      <LoadingStatus>
        <AvailabilitySkeleton total={total} isEditable={canManage} />
      </LoadingStatus>
    );
  }

  const { staff, teams } = query.data;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className={INTRO}>
        {t("teams.staff.description")}
        {teams.length === 0 ? ` ${t("teams.staff.noTeams")}` : null}
      </p>
      <StaffList
        isEditable={canManage}
        aria-label={t("members.tabs.availability")}
      >
        {staff.map((row) => (
          <StaffRow
            key={row.userId}
            organizationId={organizationId}
            row={row}
            canManage={canManage}
          />
        ))}
      </StaffList>
    </div>
  );
}

function StaffRow({
  organizationId,
  row,
  canManage,
}: {
  organizationId: string;
  row: Staff;
  canManage: boolean;
}) {
  const { t } = useTranslation("organization");
  const name = staffName(row);
  return (
    <RecordRow className="gap-y-0 max-lg:min-h-16">
      <div className="flex min-w-0 items-center gap-3">
        <MemberAvatar name={name} image={row.image} />
        <div className="min-w-0">
          <div className="font-medium wrap-anywhere">
            <bdi>{name}</bdi>
          </div>
          <div className="text-muted-foreground flex items-center gap-x-1.5 text-[0.8125rem] max-sm:flex-col max-sm:items-start lg:hidden">
            <Presence isOnline={row.online} className="text-[0.8125rem]" />
            <span aria-hidden className="max-sm:hidden">
              ·
            </span>
            <span>
              {t("teams.staff.openCount", { count: row.openConversations })}
            </span>
          </div>
        </div>
      </div>
      <Presence isOnline={row.online} className="max-lg:hidden" />
      <div className="text-muted-foreground tabular-nums max-lg:hidden">
        <span className="sr-only">{t("teams.staff.open")}: </span>
        {row.openConversations}
      </div>
      {canManage ? (
        <CapacityField organizationId={organizationId} row={row} />
      ) : (
        <div className="text-muted-foreground tabular-nums max-lg:text-end max-lg:text-[0.8125rem]">
          <span className="lg:sr-only">
            {t("teams.staff.capacity")}
            <span className="sr-only">: </span>
          </span>
          <span className="text-foreground max-lg:block lg:text-inherit">
            {row.maxOpenConversations ?? t("teams.staff.noLimit")}
          </span>
        </div>
      )}
    </RecordRow>
  );
}

function Presence({
  isOnline,
  className,
}: {
  isOnline: boolean;
  className?: string;
}) {
  const { t } = useTranslation("organization");
  return (
    <StatusDot tone={isOnline ? "success" : "neutral"} className={className}>
      {t(isOnline ? "teams.staff.online" : "teams.staff.offline")}
    </StatusDot>
  );
}

/**
 * Saved on leaving the field or with Enter; Escape puts the number back. It
 * says "Saved" inside itself, so nothing in the row moves.
 */
function CapacityField({
  organizationId,
  row,
}: {
  organizationId: string;
  row: Staff;
}) {
  const { t } = useTranslation("organization");
  const id = useId();
  const refresh = useRefreshTeams(organizationId);
  const message = useErrorMessage();
  const current = row.maxOpenConversations;
  const [draft, setDraft] = useState<string | null>(null);
  const [isRefused, setIsRefused] = useState(false);
  const save = useMutation({
    ...inbox.mutations.setCapacity,
    // Said under the row, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async () => {
      await refresh();
      setDraft(null);
    },
  });
  const { isSuccess, reset } = save;
  useEffect(() => {
    if (!isSuccess) return;
    const timer = setTimeout(reset, SAVED_MS);
    return () => clearTimeout(timer);
  }, [isSuccess, reset]);

  const change = (next: string | null) => {
    setDraft(next);
    setIsRefused(false);
    if (!save.isIdle) reset();
  };
  const commit = () => {
    if (draft === null || save.isPending) return;
    const next = parseCapacity(draft);
    if (next === undefined) return setIsRefused(true);
    if (next === current) return change(null);
    save.mutate({
      organizationId,
      userId: row.userId,
      maxOpenConversations: next,
    });
  };
  const error = isRefused
    ? t("teams.staff.invalid", { max: MAX_CAPACITY })
    : save.error
      ? message(save.error)
      : null;

  return (
    <>
      <div className="flex w-32 flex-col gap-1 lg:w-full">
        <label
          htmlFor={id}
          className="text-muted-foreground text-[0.8125rem] lg:sr-only"
        >
          {t("teams.staff.capacity")}
          <span className="sr-only">: {staffName(row)}</span>
        </label>
        <div className="relative">
          <Input
            id={id}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={draft ?? (current === null ? "" : String(current))}
            placeholder={t("teams.staff.noLimit")}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-error` : undefined}
            readOnly={save.isPending}
            className="pe-9 tabular-nums"
            onChange={(event) => change(cleanCapacity(event.target.value))}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              if (event.key === "Escape") change(null);
            }}
          />
          <span
            role="status"
            className="text-success pointer-events-none absolute inset-y-0 end-3 flex items-center text-[0.8125rem]"
          >
            {save.isPending ? (
              <Spinner className="text-muted-foreground" />
            ) : save.isSuccess ? (
              t("teams.staff.done")
            ) : null}
          </span>
        </div>
      </div>
      {error ? (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-destructive col-span-full mt-1.5 text-end text-[0.8125rem]"
        >
          {error}
        </p>
      ) : null}
    </>
  );
}

/** The list while it loads, row for row in its final shape. */
export function AvailabilitySkeleton({
  total,
  isEditable,
}: {
  /** How many people there are, as far as known. */
  total: number | undefined;
  isEditable: boolean;
}) {
  const { t } = useTranslation("organization");
  return (
    <div aria-hidden className="flex flex-col gap-3">
      <p className={INTRO}>{t("teams.staff.description")}</p>
      <StaffList isEditable={isEditable}>
        {NAME_WIDTHS.slice(0, total).map((width) => (
          <RecordRow key={width} className="gap-y-0 max-lg:min-h-16">
            <div className="flex min-w-0 items-center gap-3">
              <Bone className="size-9 shrink-0 rounded-full" />
              <div className="min-w-0 flex-1 text-[0.8125rem]">
                <LineBone width={width} className="text-sm" />
                <LineBone width="w-24" className="lg:hidden" />
                <LineBone width="w-28" className="sm:hidden" />
              </div>
            </div>
            <Bone className="h-3 w-16 rounded-full max-lg:hidden" />
            <Bone className="h-3 w-6 rounded-full max-lg:hidden" />
            <div className="flex flex-col gap-1 text-[0.8125rem]">
              <LineBone width="w-12" className="lg:hidden" />
              {isEditable ? (
                <Bone className="h-9 w-32 rounded-md max-md:h-11 lg:w-full" />
              ) : (
                <LineBone width="w-12" />
              )}
            </div>
          </RecordRow>
        ))}
      </StaffList>
    </div>
  );
}
