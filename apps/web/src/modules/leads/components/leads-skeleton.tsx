"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { Bone } from "~/modules/common/states/skeletons";
import { CONTROL_ROW } from "~/modules/inbox/components/details-parts";

import { LeadsListSkeleton } from "./leads-list";

/** As high as the title of Contacts beside its buttons: the lists start level. */
export const LEADS_HEADER_CLASS =
  "max-sm:[&>div]:min-h-11 max-sm:[&>div]:justify-center sm:[&>div]:min-h-8.5";

export function ToolbarSkeleton() {
  return (
    <div aria-hidden className="flex items-center gap-2">
      <Skeleton className="h-9 w-108 rounded-lg max-xl:hidden" />
      <Skeleton className="h-11 flex-1 rounded-md md:h-9 md:max-w-80" />
      <Skeleton className="size-11 rounded-md md:ms-auto md:h-9 md:w-22" />
    </div>
  );
}

/** The page before the workspace and its leads are known. */
export function LeadsSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <PageHeader title={t("leads.title")} className={LEADS_HEADER_CLASS} />
      <div role="status" className="flex flex-col gap-4">
        <span className="sr-only">{t("leads.loading")}</span>
        <ToolbarSkeleton />
        <LeadsListSkeleton />
      </div>
    </div>
  );
}

/** The body of the sheet before its lead is known: the same lines, as high. */
export function LeadSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div role="status" className="text-sm">
      <span className="sr-only">{t("records.loading")}</span>
      <div aria-hidden>
        <DetailList>
          {(["status", "assignee"] as const).map((field) => (
            <DetailRow
              key={field}
              label={t(`leads.fields.${field}`)}
              className={CONTROL_ROW}
            >
              <span className="flex h-8 items-center max-md:h-11">
                <Bone className="h-3 w-24 rounded-full" />
              </span>
            </DetailRow>
          ))}
        </DetailList>
        <div className="mt-3 flex flex-col gap-1 border-t py-3">
          <p className="flex min-h-8 items-center font-semibold max-md:min-h-11">
            {t("contacts.detail.details")}
          </p>
          <div>
            {["w-28", "w-40"].map((width) => (
              <div
                key={width}
                className="flex min-h-8 items-center gap-2 max-md:min-h-11"
              >
                <Bone className="size-4 rounded" />
                <Bone className={cn("h-3 rounded-full", width)} />
              </div>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-2 border-t py-4">
          <p className="font-semibold">{t("leads.fields.notes")}</p>
          <Bone className="h-30 rounded-md" />
        </div>
      </div>
    </div>
  );
}
