"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Card } from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { AgentEmptyState } from "~/modules/agents/components/agent-empty-state";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { errorKeyOf } from "~/modules/common/records/errors";
import {
  AgentSelect,
  DateRangeFilter,
  StatusChips,
} from "~/modules/common/records/filters";
import { dayRangeToIso } from "~/modules/common/records/format";
import { SetUpAgentLink } from "~/modules/common/records/set-up-agent-link";
import { useAgents } from "~/modules/common/records/use-workspace-lookups";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { appointments } from "../lib/api";
import {
  APPOINTMENT_STATUSES,
  canConfirmDirectly,
  effectiveTime,
  groupAppointments,
} from "../lib/state";
import { useAppointmentAction } from "../lib/use-appointment-action";
import { ActionDialog } from "./action-dialog";
import { AppointmentRow } from "./appointment-row";

import type { AppointmentFilters } from "../lib/api";
import type { AppointmentAction, AppointmentStatus } from "../lib/state";
import type { AppointmentSummary } from "../lib/types";
import type { DialogTarget } from "./action-dialog";

const CLOCK_TICK_MS = 60_000;

interface FocusedControl {
  element: HTMLElement;
  cardId: string;
  /** The control's stable `data-focus-key`, if it has one. */
  key: string | undefined;
}

export function AppointmentsView() {
  const { activeOrganization } = useActiveOrganization();
  if (!activeOrganization) return <ViewSkeleton />;
  return (
    <Appointments
      organizationId={activeOrganization.id}
      organizationSlug={activeOrganization.slug}
    />
  );
}

function Appointments({
  organizationId,
  organizationSlug,
}: {
  organizationId: string;
  organizationSlug: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const countFormat = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });
  const [status, setStatus] = useState<AppointmentStatus | undefined>();
  const [agentId, setAgentId] = useState<string | undefined>();
  const [range, setRange] = useState({ from: "", to: "" });
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);

  const { agents, nameOf: agentName } = useAgents(organizationId);

  const filters: AppointmentFilters = useMemo(
    () => ({ status, agentId, ...dayRangeToIso(range.from, range.to) }),
    [status, agentId, range],
  );
  const hasFilters = Boolean(status || agentId || range.from || range.to);

  const query = useInfiniteQuery(
    appointments.queries.list(organizationId, filters),
  );
  const rows = useMemo(
    () => (query.data?.pages ?? []).flatMap((page) => page.appointments),
    [query.data],
  );
  // Re-evaluate "upcoming" as time passes, not only when the data changes.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const groups = useMemo(() => groupAppointments(rows, now), [rows, now]);

  const upcoming = groups.find((group) => group.id === "upcoming")?.items[0];
  const nextTime = upcoming ? effectiveTime(upcoming) : null;
  // A card that changes group (its time passed, or an action moved it) is
  // remounted under another heading, which drops the focused control. When
  // that happens, put focus on the equivalent control of the same card, or on
  // the card itself if that control is gone.
  const focused = useRef<FocusedControl | undefined>(undefined);
  useLayoutEffect(() => {
    const last = focused.current;
    if (
      groups.length === 0 ||
      !last ||
      last.element.isConnected ||
      document.activeElement !== document.body
    ) {
      return;
    }
    focused.current = undefined;
    const card = document.querySelector<HTMLElement>(
      `[data-appointment-id="${CSS.escape(last.cardId)}"]`,
    );
    const control = last.key
      ? card?.querySelector<HTMLElement>(
          `[data-focus-key="${CSS.escape(last.key)}"]`,
        )
      : null;
    (control ?? card)?.focus();
  }, [groups]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;

  const action = useAppointmentAction(
    organizationId,
    (appointmentId) => {
      // The API wanted a time: open the picker, or point at it if already open.
      if (dialog && dialog.appointment.id !== appointmentId) return;
      const appointment = rows.find((row) => row.id === appointmentId);
      setDialog(
        (current) =>
          current ??
          (appointment
            ? { appointment, action: "confirm" as const, timeRequired: true }
            : null),
      );
      setFocusSignal((n) => n + 1);
    },
    (appointmentId, name, time) => {
      // Another appointment holds this time: show it, offer "confirm anyway".
      if (dialog && dialog.appointment.id !== appointmentId) return;
      const appointment = rows.find((row) => row.id === appointmentId);
      const taken = time ?? (appointment ? effectiveTime(appointment) : null);
      if (!appointment || !taken) return;
      if (name !== "confirm" && name !== "reschedule") return;
      setDialog({
        appointment,
        action: name,
        conflictTime: new Date(taken).toISOString(),
      });
    },
  );

  // Only close the dialog that belongs to the finished request.
  const closeDialogFor = (appointmentId: string) =>
    setDialog((current) =>
      current?.appointment.id === appointmentId ? null : current,
    );

  const run = (
    appointmentId: string,
    name: AppointmentAction,
    time?: string,
    override?: boolean,
  ) =>
    action.mutate(
      { organizationId, appointmentId, action: name, time, override },
      {
        onSuccess: () => closeDialogFor(appointmentId),
        // A missing or taken time keeps the dialog open; anything else (a
        // stale screen, no permission) has already been explained and
        // refreshed.
        onError: (error) => {
          const key = errorKeyOf(error);
          if (key !== "errorTimeRequired" && key !== "errorTimeTaken") {
            closeDialogFor(appointmentId);
          }
        },
      },
    );

  const onAction = (
    appointment: AppointmentSummary,
    name: AppointmentAction,
  ) => {
    if (name === "complete") return run(appointment.id, name);
    // An AI-read time always goes through the picker: staff check it first.
    // Otherwise confirm the time staff see: the double-confirm check and
    // any "confirm anyway" then refer to exactly this instant.
    const shown = effectiveTime(appointment);
    if (name === "confirm" && shown && canConfirmDirectly(appointment)) {
      return run(appointment.id, name, new Date(shown).toISOString());
    }
    setDialog({ appointment, action: name });
  };

  const clearFilters = () => {
    setStatus(undefined);
    setAgentId(undefined);
    setRange({ from: "", to: "" });
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader
        title={t("appointments.title")}
        description={t("appointments.description")}
      />

      <Card className="flex min-w-0 flex-col gap-3 p-3 sm:p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <AgentSelect agents={agents} value={agentId} onChange={setAgentId} />
          <DateRangeFilter
            from={range.from}
            to={range.to}
            onChange={setRange}
          />
          {hasFilters ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              <Icons.X aria-hidden />
              {t("records.clearFilters")}
            </Button>
          ) : null}
        </div>
        <StatusChips
          statuses={APPOINTMENT_STATUSES}
          value={status}
          onChange={setStatus}
          label={t("appointments.statusFilterLabel")}
          labelOf={(s) => t(`appointments.status.${s}`)}
        />
      </Card>

      {query.isError ? (
        <AgentEmptyState
          icon={<Icons.TriangleAlert />}
          title={t("appointments.listError")}
          description={t("loadError.fix")}
        >
          <Button variant="outline" onClick={() => void query.refetch()}>
            {t("records.retry")}
          </Button>
        </AgentEmptyState>
      ) : query.isPending ? (
        <ListSkeleton label={t("appointments.loading")} />
      ) : rows.length === 0 ? (
        hasFilters ? (
          <AgentEmptyState
            icon={<Icons.Filter />}
            title={t("appointments.emptyFilteredTitle")}
            description={t("appointments.emptyFilteredDescription")}
          >
            <Button variant="outline" onClick={clearFilters}>
              {t("records.clearFilters")}
            </Button>
          </AgentEmptyState>
        ) : (
          <AgentEmptyState
            icon={<Icons.Calendar />}
            title={t("appointments.emptyTitle")}
            description={t("appointments.emptyDescription")}
          >
            <SetUpAgentLink organizationSlug={organizationSlug} />
          </AgentEmptyState>
        )
      ) : (
        <div
          className="flex flex-col gap-4"
          onFocusCapture={(event) => {
            const element = event.target as HTMLElement;
            const card = element.closest<HTMLElement>("[data-appointment-id]");
            focused.current = card?.dataset.appointmentId
              ? {
                  element,
                  cardId: card.dataset.appointmentId,
                  key: element.dataset.focusKey,
                }
              : undefined;
          }}
          onBlurCapture={() => {
            // Focus that leaves on purpose (a click elsewhere) leaves the
            // element in place; only a removed element is worth restoring.
            if (focused.current?.element.isConnected) {
              focused.current = undefined;
            }
          }}
        >
          {nextTime && upcoming && (
            <a
              className="bg-muted flex flex-wrap items-center justify-between gap-2 rounded-lg p-3 text-sm hover:underline"
              href="#appointments-group-upcoming"
            >
              <span>
                {t("appointments.nextLoaded")} ·{" "}
                {t(`appointments.status.${upcoming.status}`)}
              </span>
              <time dateTime={nextTime}>
                <bdi>
                  {new Intl.DateTimeFormat(i18n.language, {
                    numberingSystem: "latn",
                    weekday: "short",
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    timeZoneName: "short",
                  }).format(new Date(nextTime))}
                </bdi>
              </time>
            </a>
          )}
          {groups.map((group) => (
            <section
              key={group.id}
              aria-labelledby={`appointments-group-${group.id}`}
              className="flex flex-col gap-3"
            >
              <div className="flex flex-col gap-0.5">
                <h2
                  id={`appointments-group-${group.id}`}
                  tabIndex={-1}
                  className="font-heading text-base leading-normal font-bold"
                >
                  {t(`appointments.groups.${group.id}.title`)}{" "}
                  <span className="text-muted-foreground font-normal">
                    ({countFormat.format(group.items.length)})
                  </span>
                </h2>
                <p className="text-muted-foreground text-sm">
                  {t(`appointments.groups.${group.id}.description`)}
                </p>
              </div>
              {/* #289: one surface per group, one compact tile row per
                  appointment; never a wall of multi-button cards. */}
              <Card className="p-1.5">
                <ul className="flex flex-col gap-0.5">
                  {group.items.map((appointment) => (
                    <AppointmentRow
                      key={appointment.id}
                      appointment={appointment}
                      organizationId={organizationId}
                      organizationSlug={organizationSlug}
                      agentName={agentName(appointment.agentId)}
                      busy={action.isPending}
                      onAction={onAction}
                    />
                  ))}
                </ul>
              </Card>
            </section>
          ))}
          {hasNextPage ? (
            <div className="flex flex-col items-center gap-2">
              <p className="text-muted-foreground text-sm">
                {t("appointments.partialHint")}
              </p>
              <Button
                variant="outline"
                disabled={isFetchingNextPage}
                onClick={() => void fetchNextPage()}
              >
                {isFetchingNextPage
                  ? t("records.loadingMore")
                  : t("records.loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <ActionDialog
        target={dialog}
        pending={action.isPending}
        focusSignal={focusSignal}
        onSubmit={(target, time, override) =>
          run(target.appointment.id, target.action, time, override)
        }
        onClose={() => setDialog(null)}
      />
    </div>
  );
}

function ListSkeleton({ label }: { label: string }) {
  return (
    <Card role="status" aria-label={label} className="flex flex-col p-1.5">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-2.5 py-2">
          <Skeleton className="size-10 shrink-0 rounded-lg" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="h-9 w-24 shrink-0" />
        </div>
      ))}
    </Card>
  );
}

function ViewSkeleton() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}
