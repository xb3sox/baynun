"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";

import { errorKeyOf } from "~/modules/common/records/errors";
import { Bone } from "~/modules/common/states/skeletons";

import { appointments } from "../lib/api";
import { summaryOf } from "../lib/state";
import { AppointmentRecord } from "./appointment-record";
import { AppointmentSkeleton } from "./appointments-skeleton";

import type { AppointmentSummary } from "../lib/types";
import type { AppointmentRecordProps } from "./appointment-record";

interface AppointmentBodyProps extends Omit<
  AppointmentRecordProps,
  "appointment" | "contact"
> {
  organizationId: string;
  appointmentId: string;
  /** The appointment as the list has it, so that the sheet opens filled in. */
  summary: AppointmentSummary | undefined;
}

/** One appointment over its list. A link opens it, filtered out or not. */
export function AppointmentSheet({
  appointmentId,
  onClose,
  fallbackFocus,
  ...props
}: Omit<AppointmentBodyProps, "appointmentId"> & {
  /** The appointment in the address. */
  appointmentId: string | undefined;
  onClose: () => void;
  /** Where the focus goes when its row is not on the page. */
  fallbackFocus: () => HTMLElement | null;
}) {
  // The one on show stays while the sheet slides out.
  const [shownId, setShownId] = useState(appointmentId);
  const sheetRef = useRef<HTMLDivElement>(null);
  if (appointmentId && appointmentId !== shownId) setShownId(appointmentId);

  // The button that was pressed is gone once its action is done.
  const status = props.summary?.status;
  useEffect(() => {
    if (status && document.activeElement === document.body) {
      sheetRef.current?.focus();
    }
  }, [status]);

  return (
    <Sheet
      open={Boolean(appointmentId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        ref={sheetRef}
        size="sm"
        className="outline-none"
        data-appointment-id={shownId}
        // Read first: no small button at the top asks for attention.
        initialFocus={sheetRef}
        // A link from another page opens it too: then its row takes the focus.
        finalFocus={() =>
          document.querySelector<HTMLElement>(
            `[data-slot="appointment-row"][data-appointment-id="${CSS.escape(shownId ?? "")}"] a`,
          ) ??
          fallbackFocus() ??
          true
        }
      >
        {shownId ? (
          <AppointmentBody {...props} key={shownId} appointmentId={shownId} />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function AppointmentBody({
  organizationId,
  appointmentId,
  summary,
  ...props
}: AppointmentBodyProps) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(
    appointments.queries.detail(organizationId, appointmentId),
  );
  const appointment = query.data ? summaryOf(query.data) : summary;
  const errorKey = query.data ? undefined : errorKeyOf(query.error);
  const isGone = query.isError && errorKey === "errorNotFound";
  if (appointment && !isGone) {
    return (
      <AppointmentRecord
        {...props}
        appointment={appointment}
        contact={query.data ? query.data.contact : undefined}
        onRetry={
          query.isError && !query.data ? () => query.refetch() : undefined
        }
      />
    );
  }

  return (
    <>
      <SheetHeader>
        <SheetTitle
          className={query.isError ? "text-base font-semibold" : "sr-only"}
        >
          {t("appointments.detail.label")}
        </SheetTitle>
        <SheetDescription className="sr-only">
          {t("appointments.description")}
        </SheetDescription>
        {query.isError ? null : (
          <>
            {/* As high as a line of text, which is taller in Arabic. */}
            <div className="flex h-lh items-center text-base">
              <Bone className="h-4 w-40 rounded-full" />
            </div>
            <div className="flex h-lh items-center text-sm">
              <Bone className="h-3 w-52 rounded-full" />
            </div>
          </>
        )}
      </SheetHeader>
      <SheetBody className={query.isError ? undefined : "pt-0"}>
        {!query.isError ? (
          <AppointmentSkeleton />
        ) : isGone ? (
          <EmptyState
            icon={<Icons.Calendar />}
            title={t("appointments.detail.notFound")}
            description={t("appointments.detail.notFoundDescription")}
          />
        ) : (
          <ErrorRetry
            title={t("appointments.detail.error")}
            description={
              errorKey === "errorForbidden"
                ? t("records.errorForbidden")
                : t("loadError.fix")
            }
            retryLabel={t("records.retry")}
            onRetry={() => query.refetch()}
          />
        )}
      </SheetBody>
    </>
  );
}
