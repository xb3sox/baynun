"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { inbox } from "../lib/api";
import { useErrorMessage } from "../lib/use-inbox-mutations";
import { LabelChip } from "./label-chip";
import { LabelForm } from "./manage-labels-dialog";

interface StatusRow {
  id: string;
  name: string;
  color: string;
}

/**
 * Create, rename, recolour and delete workspace statuses (issue #518, admins
 * and owners). Deleting one clears it from every conversation.
 */
export function ManageStatusesDialog({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    ...inbox.queries.customStatuses(organizationId),
    enabled: open,
  });
  const { create } = useStatusMutations(organizationId);
  const message = useErrorMessage();
  const statuses = query.data?.customStatuses ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)]">
        <DialogHeader>
          <DialogTitle>{t("inbox.tickets.manageTitle")}</DialogTitle>
          <DialogDescription>
            {t("inbox.tickets.manageDescription")}
          </DialogDescription>
        </DialogHeader>
        <LabelForm
          nameLabel={t("inbox.tickets.statusName")}
          namePlaceholder={t("inbox.tickets.statusNamePlaceholder")}
          submitLabel={t("inbox.tickets.createStatus")}
          pending={create.isPending}
          error={create.error ? message(create.error) : null}
          onChange={() => create.reset()}
          onSubmit={(values, reset) =>
            create.mutate({ organizationId, ...values }, { onSuccess: reset })
          }
        />
        {query.isPending ? (
          <Skeleton className="h-9 w-full" />
        ) : query.isError ? (
          <LoadErrorRow
            title={t("inbox.tickets.statusLoadError")}
            retryLabel={t("inbox.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <ul className="flex flex-col divide-y">
            {statuses.map((status) => (
              <ManageStatusRow
                key={status.id}
                organizationId={organizationId}
                status={status}
              />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ManageStatusRow({
  organizationId,
  status,
}: {
  organizationId: string;
  status: StatusRow;
}) {
  const { t } = useTranslation("dashboard");
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const { update, remove } = useStatusMutations(organizationId);
  const message = useErrorMessage();

  if (mode === "edit") {
    return (
      <li className="py-3">
        <LabelForm
          initial={status}
          nameLabel={t("inbox.tickets.statusName")}
          namePlaceholder={t("inbox.tickets.statusNamePlaceholder")}
          submitLabel={t("inbox.labels.save")}
          pending={update.isPending}
          error={update.error ? message(update.error) : null}
          onChange={() => update.reset()}
          onCancel={() => setMode("view")}
          onSubmit={(values) =>
            update.mutate(
              { organizationId, statusId: status.id, ...values },
              { onSuccess: () => setMode("view") },
            )
          }
        />
      </li>
    );
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      {mode === "delete" ? (
        <>
          <span dir="auto" className="min-w-0 flex-1 text-sm">
            {t("inbox.tickets.confirmDeleteStatus", { name: status.name })}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate({ organizationId, statusId: status.id })
              }
            >
              {t("inbox.labels.delete")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMode("view")}>
              {t("inbox.cancel")}
            </Button>
          </div>
          {remove.error ? (
            <p role="alert" className="text-destructive w-full text-sm">
              {message(remove.error)}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <LabelChip name={status.name} color={status.color} />
          <div className="flex gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t("inbox.labels.rename")}: ${status.name}`}
              onClick={() => setMode("edit")}
            >
              <Icons.Pencil aria-hidden />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t("inbox.labels.delete")}: ${status.name}`}
              onClick={() => setMode("delete")}
            >
              <Icons.Trash aria-hidden />
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

/** Failures are shown inline by the dialog, so these never toast them. */
function useStatusMutations(organizationId: string) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const key = inbox.key(organizationId);
  const refresh = (title: string) => async () => {
    await Promise.all(
      ["custom-statuses", "conversations", "conversation"].map((part) =>
        queryClient.invalidateQueries({ queryKey: [...key, part] }),
      ),
    );
    toast.add({ title, type: "success" });
  };

  const create = useMutation({
    ...inbox.mutations.createCustomStatus,
    onSuccess: refresh(t("inbox.tickets.statusCreated")),
    onError: () => undefined,
  });
  const update = useMutation({
    ...inbox.mutations.updateCustomStatus,
    onSuccess: refresh(t("inbox.tickets.statusUpdated")),
    onError: () => undefined,
  });
  const remove = useMutation({
    ...inbox.mutations.deleteCustomStatus,
    onSuccess: refresh(t("inbox.tickets.statusDeleted")),
    onError: () => undefined,
  });
  return { create, update, remove };
}
