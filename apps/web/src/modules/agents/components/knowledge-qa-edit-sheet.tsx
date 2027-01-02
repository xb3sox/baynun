"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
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
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { FieldsSkeleton } from "~/modules/common/states/skeletons";
import { neverLoaded } from "~/modules/inbox/lib/api";

import { fetchQaPairs, qaPairsKey } from "../lib/knowledge-api";
import { KnowledgeQaTab } from "./knowledge-qa-tab";

import type { KnowledgeSource } from "../lib/knowledge-api";

interface EditProps {
  readonly orgId: string;
  readonly agentId: string;
  /** Opens the test chat. */
  readonly onTest: () => void;
}

/** Edits a Q&A set's pairs in place; saving reindexes the set. */
export function KnowledgeQaEditSheet({
  source,
  onClose,
  finalFocus,
  ...props
}: EditProps & {
  readonly source: KnowledgeSource | null;
  readonly onClose: () => void;
  /** Where the focus goes when the sheet closes; false leaves it alone. */
  readonly finalFocus: () => HTMLElement | null | false;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  // While it slides out, the sheet keeps showing the set it had.
  const [shown, setShown] = useState(source);
  const [isDirty, setIsDirty] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  if (source && source !== shown) setShown(source);

  const handleLeave = () => {
    setIsAsking(false);
    setIsDirty(false);
    onClose();
  };

  return (
    <Sheet
      open={source !== null}
      onOpenChange={(open) => {
        if (open) return;
        if (isDirty) setIsAsking(true);
        else onClose();
      }}
    >
      <SheetContent size="md" finalFocus={finalFocus}>
        <SheetHeader>
          <SheetTitle className="wrap-anywhere">
            {t("agents.sources.qa.edit.title")}
            {shown && (
              <>
                {": "}
                <bdi>{shown.name}</bdi>
              </>
            )}
          </SheetTitle>
          <SheetDescription>
            {t("agents.sources.qa.edit.description")}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          {shown && (
            <EditForm
              key={shown.id}
              {...props}
              sourceId={shown.id}
              onDirtyChange={setIsDirty}
              onSaved={handleLeave}
            />
          )}
        </SheetBody>
      </SheetContent>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("common:ui.leaveTitle")}
        description={t("common:ui.leaveDescription")}
        confirmLabel={t("common:ui.leave")}
        cancelLabel={t("common:ui.keepEditing")}
        destructive
        keepOpen
        onConfirm={handleLeave}
      />
      <LeaveGuard isDirty={isDirty} />
    </Sheet>
  );
}

function EditForm({
  orgId,
  agentId,
  sourceId,
  onDirtyChange,
  onSaved,
  onTest,
}: EditProps & {
  readonly sourceId: string;
  readonly onDirtyChange: (isDirty: boolean) => void;
  readonly onSaved: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const pairs = useQuery({
    queryKey: qaPairsKey(orgId, agentId, sourceId),
    queryFn: () => fetchQaPairs(orgId, agentId, sourceId),
    // Each opening reads the saved set fresh, once: the form copies it, and a
    // later reading that fails would take away what is being typed.
    gcTime: 0,
    staleTime: "static",
  });

  if (neverLoaded(pairs)) {
    return (
      <LoadErrorRow
        title={t("agents.sources.qa.edit.loadFailed")}
        retryLabel={t("records.retry")}
        onRetry={() => pairs.refetch()}
      />
    );
  }

  if (!pairs.data) {
    return (
      <div aria-busy>
        <FieldsSkeleton fields={2} tall />
      </div>
    );
  }

  // No stored pairs (purged, or never indexed): saving would replace the set
  // with whatever is typed, so there is nothing to edit here.
  if (pairs.data.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("agents.sources.qa.edit.noPairs")}
      </p>
    );
  }

  return (
    <KnowledgeQaTab
      orgId={orgId}
      agentId={agentId}
      edit={{ sourceId, pairs: pairs.data }}
      onDirtyChange={onDirtyChange}
      onAdded={onSaved}
      onTest={onTest}
    />
  );
}
