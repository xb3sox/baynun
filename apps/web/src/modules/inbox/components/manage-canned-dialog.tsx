"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Textarea } from "@workspace/ui-web/textarea";

import { inbox } from "../lib/api";
import { ONE_LINE } from "../lib/one-line";
import { useErrorMessage, useInboxMutations } from "../lib/use-inbox-mutations";
import { ManageFormActions, ManageListDialog } from "./manage-list-dialog";

import type { CannedReply } from "../lib/canned";
import type { ManageFormProps } from "./manage-list-dialog";

/** Create, edit and delete saved replies (admins and owners). */
export function ManageCannedDialog({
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
    ...inbox.queries.cannedResponses(organizationId),
    enabled: open,
  });
  const { deleteCanned } = useInboxMutations(organizationId);
  const message = useErrorMessage();

  return (
    <ManageListDialog<CannedReply>
      open={open}
      onOpenChange={onOpenChange}
      title={t("inbox.canned.manageTitle")}
      description={t("inbox.canned.manageDescription")}
      items={query.data?.cannedResponses}
      query={query}
      errorTitle={t("inbox.canned.loadError")}
      emptyText={t("inbox.canned.emptyAdminHint")}
      addLabel={t("inbox.canned.create")}
      nameOf={(reply) => reply.title}
      renderItem={(reply) => (
        <div className="flex min-w-0 flex-col text-sm">
          <bdi
            title={reply.title}
            className={cn(ONE_LINE, "max-w-full self-start font-medium")}
          >
            {reply.title}
          </bdi>
          <bdi
            className={cn(
              ONE_LINE,
              "text-muted-foreground max-w-full self-start text-[0.8125rem]",
            )}
          >
            {reply.body}
          </bdi>
        </div>
      )}
      renderForm={(props) => (
        <EditReply organizationId={organizationId} {...props} />
      )}
      remove={{
        title: (reply) =>
          t("inbox.canned.confirmDelete", { title: reply.title }),
        description: t("inbox.canned.deleteHint"),
        isPending: deleteCanned.isPending,
        error: deleteCanned.error ? message(deleteCanned.error) : null,
        reset: deleteCanned.reset,
        run: (reply, onDone) =>
          deleteCanned.mutate(
            { organizationId, cannedResponseId: reply.id },
            { onSuccess: onDone },
          ),
      }}
    />
  );
}

function EditReply({
  organizationId,
  item,
  onSaved,
  onCancel,
}: ManageFormProps<CannedReply> & { organizationId: string }) {
  const { t } = useTranslation("dashboard");
  const { createCanned, updateCanned } = useInboxMutations(organizationId);
  const message = useErrorMessage();
  const titleId = useId();
  const bodyId = useId();
  const errorId = useId();
  const [title, setTitle] = useState(item?.title ?? "");
  const [body, setBody] = useState(item?.body ?? "");
  const values = { title: title.trim(), body: body.trim() };
  const { error, isPending, reset } = item ? updateCanned : createCanned;
  const disabled = !values.title || !values.body || isPending;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        // Portals keep the React tree: the reply box behind must not send.
        e.stopPropagation();
        if (disabled) return;
        const done = { onSuccess: onSaved };
        if (item) {
          updateCanned.mutate(
            { organizationId, cannedResponseId: item.id, ...values },
            done,
          );
        } else createCanned.mutate({ organizationId, ...values }, done);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={titleId}>{t("inbox.canned.titleLabel")}</Label>
        <Input
          id={titleId}
          dir="auto"
          autoComplete="off"
          value={title}
          maxLength={100}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            reset();
          }}
        />
        {error ? (
          <p id={errorId} role="alert" className="text-destructive text-sm">
            {message(error)}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={bodyId}>{t("inbox.canned.bodyLabel")}</Label>
        <Textarea
          id={bodyId}
          dir="auto"
          value={body}
          maxLength={4000}
          className="max-h-48 min-h-24"
          onChange={(e) => {
            setBody(e.target.value);
            reset();
          }}
        />
      </div>
      <ManageFormActions
        submitLabel={t(item ? "inbox.canned.save" : "inbox.canned.create")}
        disabled={disabled}
        onCancel={onCancel}
      />
    </form>
  );
}
