"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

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

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";
import { errorKeyOf } from "~/modules/common/records/errors";
import { useMembers } from "~/modules/common/records/use-workspace-lookups";
import { Bone } from "~/modules/common/states/skeletons";

import { leads } from "../lib/api";
import { LeadRecord } from "./lead-record";
import { LeadSkeleton } from "./leads-skeleton";

import type { LeadSummary } from "../lib/types";

interface LeadBodyProps {
  organizationId: string;
  organizationSlug: string;
  leadId: string;
  /** The lead as the list has it, so that the sheet opens filled in. */
  summary: LeadSummary | undefined;
  agentName: (id: string) => string | undefined;
  onDirtyChange: (isDirty: boolean) => void;
}

/** One lead over its list. With something unsaved, every way out asks first. */
export function LeadSheet({
  leadId,
  onOpen,
  onClose,
  ...props
}: Omit<LeadBodyProps, "leadId" | "onDirtyChange"> & {
  /** The lead in the address. */
  leadId: string | undefined;
  onOpen: (leadId: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("common");
  // The lead on show stays while the sheet slides out, and while it is held.
  const [shownId, setShownId] = useState(leadId);
  const [isDirty, setIsDirty] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  /** A new number starts the sheet over, without what was typed. */
  const [run, setRun] = useState(0);
  const sheetRef = useRef<HTMLDivElement>(null);
  // Read ahead: the people to assign to are there when a lead opens.
  useMembers(props.organizationId);
  if (leadId && leadId !== shownId && !isDirty) setShownId(leadId);
  // Back took the lead out of the address with something unsaved.
  const isHeld = isDirty && leadId !== shownId;

  const handleLeave = () => {
    setIsAsking(false);
    setIsDirty(false);
    setRun(run + 1);
    if (!isHeld) onClose();
  };
  const handleStay = () => {
    setIsAsking(false);
    if (isHeld && shownId) onOpen(shownId);
  };

  return (
    <Sheet
      open={Boolean(leadId) || isHeld}
      onOpenChange={(open) => {
        if (open) return;
        if (isDirty) setIsAsking(true);
        else onClose();
      }}
    >
      <SheetContent
        ref={sheetRef}
        size="sm"
        className="outline-none"
        // Read first: no small button at the top asks for attention.
        initialFocus={sheetRef}
        // A link from another page opens it too: then its row takes the focus.
        finalFocus={() =>
          document.querySelector<HTMLElement>(
            `[data-lead-id="${CSS.escape(shownId ?? "")}"] a`,
          ) ?? true
        }
      >
        {shownId ? (
          <LeadBody
            {...props}
            key={`${shownId}-${run}`}
            leadId={shownId}
            onDirtyChange={setIsDirty}
          />
        ) : null}
      </SheetContent>
      <ConfirmDialog
        open={isAsking || isHeld}
        onOpenChange={(open) => {
          if (!open) handleStay();
        }}
        title={t("ui.leaveTitle")}
        description={t("ui.leaveDescription")}
        confirmLabel={t("ui.leave")}
        cancelLabel={t("ui.keepEditing")}
        destructive
        keepOpen
        onConfirm={handleLeave}
      />
      {/* The links in the sheet, a reload, and Back to another page. */}
      <LeaveGuard isDirty={isDirty && !isHeld} />
    </Sheet>
  );
}

function LeadBody({ leadId, summary, ...props }: LeadBodyProps) {
  const { t } = useTranslation("dashboard");
  // As it was in the list when the sheet opened: enough until the rest is here.
  const [row] = useState(summary);
  const query = useQuery({
    ...leads.queries.detail(props.organizationId, leadId),
    placeholderData: row && { ...row, contact: null, conversation: null },
  });
  if (query.data) return <LeadRecord {...props} lead={query.data} />;

  const errorKey = errorKeyOf(query.error);
  return (
    <>
      <SheetHeader>
        <SheetTitle
          className={query.isError ? "text-base font-semibold" : "sr-only"}
        >
          {t("leads.detail.label")}
        </SheetTitle>
        <SheetDescription className="sr-only">
          {t("leads.description")}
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
          <LeadSkeleton />
        ) : errorKey === "errorNotFound" ? (
          <EmptyState
            icon={<Icons.UserRound />}
            title={t("leads.detail.notFound")}
            description={t("leads.detail.notFoundDescription")}
          />
        ) : (
          <ErrorRetry
            title={t("leads.detail.error")}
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
