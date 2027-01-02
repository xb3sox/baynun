"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { toast } from "@workspace/ui-web/toast";

import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { focusList } from "~/modules/organization/lib/focus-list";
import { LoadingStatus } from "~/modules/organization/members/loading-status";
import {
  PanelHead,
  PanelSkeleton,
} from "~/modules/organization/settings/section-panel";

import { automation } from "../../lib/automation-api";
import { useErrorMessage } from "../../lib/use-inbox-mutations";
import { AutomationSheet } from "./automation-editor";
import {
  DeleteDialog,
  EditLink,
  NewButton,
  useActionNames,
  useRefreshAutomation,
} from "./parts";

import type { AutomationMacro } from "../../lib/automation";
import type { AutomationFormValues } from "./automation-editor";

const COLUMNS = "minmax(0,1fr) 1rem";

/** Saved steps that staff run on a conversation. */
export function MacrosPanel({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation("dashboard");
  const message = useErrorMessage();
  const actionNames = useActionNames();
  const refresh = useRefreshAutomation(organizationId);
  const query = useQuery(automation.queries.macros(organizationId));
  const [editing, setEditing] = useState<AutomationMacro | "new" | null>(null);
  const [deleting, setDeleting] = useState<AutomationMacro | null>(null);

  const saved = async (title: string) => {
    await refresh();
    setEditing(null);
    toast.add({ title, type: "success" });
  };
  const create = useMutation({
    ...automation.mutations.createMacro,
    onSuccess: () => saved(t("automation.macros.created")),
    // Said in the sheet.
    onError: () => undefined,
  });
  const update = useMutation({
    ...automation.mutations.updateMacro,
    onSuccess: () => saved(t("automation.macros.updated")),
    onError: () => undefined,
  });
  const save = editing === "new" ? create : update;

  const open = (macro: AutomationMacro | "new") => {
    create.reset();
    update.reset();
    setEditing(macro);
  };
  const handleSubmit = ({ name, actions }: AutomationFormValues) => {
    if (editing === "new") create.mutate({ organizationId, name, actions });
    else if (editing) {
      update.mutate({ organizationId, macroId: editing.id, name, actions });
    }
  };

  if (!query.data) {
    return query.isError ? (
      <LoadErrorRow
        title={t("automation.macros.loadError")}
        retryLabel={t("records.retry")}
        onRetry={() => query.refetch()}
      />
    ) : (
      <MacrosSkeleton />
    );
  }

  const { macros } = query.data;
  const add = (
    <NewButton onClick={() => open("new")}>
      {t("automation.macros.new")}
    </NewButton>
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {macros.length > 0 ? (
        <>
          <PanelHead action={add}>{t("automation.macros.intro")}</PanelHead>
          <RecordList
            columns={COLUMNS}
            isLastAtEnd
            aria-label={t("automation.tabs.macros")}
          >
            {macros.map((macro) => (
              <RecordRow key={macro.id} className="max-md:py-3 md:py-2.5">
                <div className="min-w-0">
                  <EditLink name={macro.name} onClick={() => open(macro)} />
                  <p className="text-muted-foreground text-pretty max-md:text-xs">
                    {actionNames(macro.actions)}
                  </p>
                </div>
                <RecordActions>
                  <RowMenu name={isolate(macro.name)}>
                    <DropdownMenuItem onClick={() => open(macro)}>
                      {t("automation.edit")}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => setDeleting(macro)}
                    >
                      {t("automation.delete")}
                    </DropdownMenuItem>
                  </RowMenu>
                </RecordActions>
              </RecordRow>
            ))}
          </RecordList>
        </>
      ) : (
        <EmptyState
          icon={<Icons.Zap />}
          title={t("automation.macros.empty")}
          description={t("automation.macros.emptyHint")}
        >
          {add}
        </EmptyState>
      )}
      <AutomationSheet
        kind="macro"
        organizationId={organizationId}
        item={editing}
        pending={save.isPending}
        error={save.error ? message(save.error) : null}
        onClose={() => setEditing(null)}
        onSubmit={handleSubmit}
      />
      <DeleteMacro
        organizationId={organizationId}
        macro={deleting}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}

export function MacrosSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <LoadingStatus>
      <PanelSkeleton
        columns="minmax(0,1fr)"
        cells={0}
        text={t("automation.macros.intro")}
        hasAction
        className="md:min-h-15"
      />
    </LoadingStatus>
  );
}

function DeleteMacro({
  organizationId,
  macro,
  onClose,
}: {
  organizationId: string;
  macro: AutomationMacro | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const message = useErrorMessage();
  const refresh = useRefreshAutomation(organizationId);
  /** The last one stays while the question fades out. */
  const [shown, setShown] = useState(macro);
  if (macro && macro !== shown) setShown(macro);
  const remove = useMutation({
    ...automation.mutations.deleteMacro,
    onError: () => undefined,
    onSuccess: async () => {
      onClose();
      toast.add({ title: t("automation.macros.deleted"), type: "success" });
      await refresh();
      focusList();
    },
  });
  return (
    <DeleteDialog
      name={shown?.name ?? ""}
      description={t("automation.macros.deleteBody")}
      isOpen={macro !== null}
      isPending={remove.isPending}
      error={remove.error ? message(remove.error) : null}
      onClose={() => {
        onClose();
        remove.reset();
      }}
      onConfirm={() =>
        macro && remove.mutate({ organizationId, macroId: macro.id })
      }
    />
  );
}
