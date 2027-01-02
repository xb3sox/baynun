"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import {
  RecordActions,
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";

import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { Bone } from "~/modules/common/states/skeletons";
import { LEADS_HEADER_CLASS } from "~/modules/leads/components/leads-skeleton";

import {
  ACTIONS_CLASS,
  LIST_CLASS,
  NARROW_LINES,
  ROW_CLASS,
  WIDE_ONLY,
} from "./appointments-layout";

/** The title and the one Filter button share the first line. */
export const HEADER_LINE = "grid *:[grid-area:1/1]";

/** The page's title, the same while loading and after. */
export function useAppointmentsHeader() {
  const { t } = useTranslation("dashboard");
  return { title: t("appointments.title"), className: LEADS_HEADER_CLASS };
}

export function FilterSkeleton() {
  return (
    <Bone className="size-11 justify-self-end rounded-md md:-mt-0.5 md:h-9 md:w-22" />
  );
}

/** The page before the workspace and its appointments are known. */
export function AppointmentsSkeleton() {
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <div className={HEADER_LINE}>
        <PageHeader {...useAppointmentsHeader()} />
        <FilterSkeleton />
      </div>
      <AppointmentsListSkeleton />
    </div>
  );
}

/** Two groups, row for row in their final shape. */
export function AppointmentsListSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div role="status" className="@container flex flex-col gap-6">
      <span className="sr-only">{t("appointments.loading")}</span>
      {[3, 3].map((rows, group) => (
        <div key={group} aria-hidden className="flex flex-col gap-3">
          <div className="flex h-6 items-center">
            <Bone className="h-3.5 w-28 rounded-full" />
          </div>
          <RecordList
            columns="var(--appointment-columns)"
            className={LIST_CLASS}
          >
            {Array.from({ length: rows }, (_, row) => (
              <RecordRow key={row} className={ROW_CLASS}>
                <RecordCell className={WIDE_ONLY}>
                  <Bone className="h-3 w-32 rounded-full" />
                </RecordCell>
                <div className="flex h-lh items-center">
                  <Bone
                    className={cn(
                      "h-3 rounded-full",
                      row % 2 ? "w-28" : "w-36",
                    )}
                  />
                </div>
                <RecordCell className="@max-4xl:hidden">
                  <Bone className="h-3 w-24 rounded-full" />
                </RecordCell>
                <RecordCell className={WIDE_ONLY}>
                  <Bone className="h-3 w-20 rounded-full" />
                </RecordCell>
                <RecordActions className={ACTIONS_CLASS}>
                  <Bone className="h-11 w-20 rounded-md md:h-8" />
                  <span className="size-11 md:size-8" />
                </RecordActions>
                <div className={NARROW_LINES}>
                  <div className="flex h-lh items-center">
                    <Bone className="h-3 w-48 rounded-full" />
                  </div>
                  <div className="flex h-lh items-center">
                    <Bone className="h-3 w-24 rounded-full" />
                  </div>
                </div>
              </RecordRow>
            ))}
          </RecordList>
        </div>
      ))}
    </div>
  );
}

/** The body of the sheet before its appointment is known: the same lines. */
export function AppointmentSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div role="status">
      <span className="sr-only">{t("records.loading")}</span>
      <DetailList aria-hidden>
        {[
          { label: t("leads.fields.status"), width: "w-24" },
          { label: t("appointments.time"), width: "w-40" },
          { label: t("appointments.service"), width: "w-32" },
        ].map(({ label, width }) => (
          <DetailRow key={label} label={label}>
            <span className="flex h-lh items-center">
              <Bone className={cn("h-3 rounded-full", width)} />
            </span>
          </DetailRow>
        ))}
      </DetailList>
    </div>
  );
}
