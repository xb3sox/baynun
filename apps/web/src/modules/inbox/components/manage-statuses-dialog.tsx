"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { inbox } from "../lib/api";
import { useErrorMessage } from "../lib/use-inbox-mutations";
import { LabelForm, LabelName } from "./label-form";
import { ManageListDialog } from "./manage-list-dialog";

import type { LabelRow } from "./label-form";
import type { ManageFormProps } from "./manage-list-dialog";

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
  const { remove } = useStatusMutations(organizationId);
  const message = useErrorMessage();

  return (
    <ManageListDialog<LabelRow>
      open={open}
      onOpenChange={onOpenChange}
      title={t("inbox.tickets.manageTitle")}
      description={t("inbox.tickets.manageDescription")}
      items={query.data?.customStatuses}
      query={query}
      errorTitle={t("inbox.tickets.statusLoadError")}
      emptyText={t("inbox.tickets.statusEmpty")}
      addLabel={t("inbox.tickets.createStatus")}
      nameOf={(status) => status.name}
      renderItem={(status) => (
        <LabelName name={status.name} color={status.color} />
      )}
      renderForm={(props) => (
        <EditStatus organizationId={organizationId} {...props} />
      )}
      remove={{
        title: (status) =>
          t("inbox.tickets.confirmDeleteStatus", { name: status.name }),
        description: t("inbox.tickets.deleteStatusHint"),
        isPending: remove.isPending,
        error: remove.error ? message(remove.error) : null,
        reset: remove.reset,
        run: (status, onDone) =>
          remove.mutate(
            { organizationId, statusId: status.id },
            { onSuccess: onDone },
          ),
      }}
    />
  );
}

function EditStatus({
  organizationId,
  item,
  onSaved,
  onCancel,
}: ManageFormProps<LabelRow> & { organizationId: string }) {
  const { t } = useTranslation("dashboard");
  const { create, update } = useStatusMutations(organizationId);
  const message = useErrorMessage();
  const { error, isPending, reset } = item ? update : create;

  return (
    <LabelForm
      initial={item}
      nameLabel={t("inbox.tickets.statusName")}
      namePlaceholder={t("inbox.tickets.statusNamePlaceholder")}
      submitLabel={t(item ? "inbox.labels.save" : "inbox.tickets.createStatus")}
      pending={isPending}
      error={error ? message(error) : null}
      onChange={reset}
      onCancel={onCancel}
      onSubmit={(values) => {
        const done = { onSuccess: onSaved };
        if (item) {
          update.mutate({ organizationId, statusId: item.id, ...values }, done);
        } else create.mutate({ organizationId, ...values }, done);
      }}
    />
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
