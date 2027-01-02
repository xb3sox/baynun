"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";

import { inbox } from "../lib/api";
import { useErrorMessage, useInboxMutations } from "../lib/use-inbox-mutations";
import { LabelForm, LabelName } from "./label-form";
import { ManageListDialog } from "./manage-list-dialog";

import type { LabelRow } from "./label-form";
import type { ManageFormProps } from "./manage-list-dialog";

/** Create, rename, recolour and delete workspace labels (admins and owners). */
export function ManageLabelsDialog({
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
    ...inbox.queries.labels(organizationId),
    enabled: open,
  });
  const { deleteLabel } = useInboxMutations(organizationId);
  const message = useErrorMessage();

  return (
    <ManageListDialog<LabelRow>
      open={open}
      onOpenChange={onOpenChange}
      title={t("inbox.labels.manageTitle")}
      description={t("inbox.labels.manageDescription")}
      items={query.data?.labels}
      query={query}
      errorTitle={t("inbox.labels.loadError")}
      emptyText={t("inbox.labels.emptyAdminHint")}
      addLabel={t("inbox.labels.create")}
      nameOf={(label) => label.name}
      renderItem={(label) => (
        <LabelName name={label.name} color={label.color} />
      )}
      renderForm={(props) => (
        <EditLabel organizationId={organizationId} {...props} />
      )}
      remove={{
        title: (label) => t("inbox.labels.confirmDelete", { name: label.name }),
        description: t("inbox.labels.deleteHint"),
        isPending: deleteLabel.isPending,
        error: deleteLabel.error ? message(deleteLabel.error) : null,
        reset: deleteLabel.reset,
        run: (label, onDone) =>
          deleteLabel.mutate(
            { organizationId, labelId: label.id },
            { onSuccess: onDone },
          ),
      }}
    />
  );
}

function EditLabel({
  organizationId,
  item,
  onSaved,
  onCancel,
}: ManageFormProps<LabelRow> & { organizationId: string }) {
  const { t } = useTranslation("dashboard");
  const { createLabel, updateLabel } = useInboxMutations(organizationId);
  const message = useErrorMessage();
  const { error, isPending, reset } = item ? updateLabel : createLabel;

  return (
    <LabelForm
      initial={item}
      submitLabel={t(item ? "inbox.labels.save" : "inbox.labels.create")}
      pending={isPending}
      error={error ? message(error) : null}
      onChange={reset}
      onCancel={onCancel}
      onSubmit={(values) => {
        const done = { onSuccess: onSaved };
        if (item) {
          updateLabel.mutate(
            { organizationId, labelId: item.id, ...values },
            done,
          );
        } else createLabel.mutate({ organizationId, ...values }, done);
      }}
    />
  );
}
