"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";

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
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Textarea } from "@workspace/ui-web/textarea";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { inbox } from "../lib/api";
import { useErrorMessage, useInboxMutations } from "../lib/use-inbox-mutations";

import type { CannedReply } from "../lib/canned";

/** Create, edit and delete canned replies (admins and owners). */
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
  const { createCanned } = useInboxMutations(organizationId);
  const message = useErrorMessage();
  const replies = query.data?.cannedResponses ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)]">
        <DialogHeader>
          <DialogTitle>{t("inbox.canned.manageTitle")}</DialogTitle>
          <DialogDescription>
            {t("inbox.canned.manageDescription")}
          </DialogDescription>
        </DialogHeader>
        <CannedForm
          submitLabel={t("inbox.canned.create")}
          pending={createCanned.isPending}
          error={createCanned.error ? message(createCanned.error) : null}
          onChange={() => createCanned.reset()}
          onSubmit={(values, reset) =>
            createCanned.mutate(
              { organizationId, ...values },
              { onSuccess: reset },
            )
          }
        />
        {query.isPending ? (
          <Skeleton className="h-12 w-full" />
        ) : query.isError ? (
          <LoadErrorRow
            title={t("inbox.canned.loadError")}
            retryLabel={t("inbox.retry")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <ul className="flex flex-col divide-y">
            {replies.map((reply) => (
              <ManageCannedRow
                key={reply.id}
                organizationId={organizationId}
                reply={reply}
              />
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ManageCannedRow({
  organizationId,
  reply,
}: {
  organizationId: string;
  reply: CannedReply;
}) {
  const { t } = useTranslation("dashboard");
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const { updateCanned, deleteCanned } = useInboxMutations(organizationId);
  const message = useErrorMessage();

  if (mode === "edit") {
    return (
      <li className="py-3">
        <CannedForm
          initial={reply}
          submitLabel={t("inbox.canned.save")}
          pending={updateCanned.isPending}
          error={updateCanned.error ? message(updateCanned.error) : null}
          onChange={() => updateCanned.reset()}
          onCancel={() => setMode("view")}
          onSubmit={(values) =>
            updateCanned.mutate(
              { organizationId, cannedResponseId: reply.id, ...values },
              { onSuccess: () => setMode("view") },
            )
          }
        />
      </li>
    );
  }

  return (
    <li className="flex flex-wrap items-start justify-between gap-2 py-2">
      {mode === "delete" ? (
        <>
          <span dir="auto" className="min-w-0 flex-1 text-sm">
            {t("inbox.canned.confirmDelete", { title: reply.title })}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="destructive"
              disabled={deleteCanned.isPending}
              onClick={() =>
                deleteCanned.mutate({
                  organizationId,
                  cannedResponseId: reply.id,
                })
              }
            >
              {t("inbox.canned.delete")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setMode("view")}>
              {t("inbox.cancel")}
            </Button>
          </div>
          {deleteCanned.error ? (
            <p role="alert" className="text-destructive w-full text-sm">
              {message(deleteCanned.error)}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span dir="auto" className="truncate text-sm font-medium">
              {reply.title}
            </span>
            <span
              dir="auto"
              className="text-muted-foreground line-clamp-2 text-xs"
            >
              {reply.body}
            </span>
          </div>
          <div className="flex gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t("inbox.canned.edit")}: ${reply.title}`}
              onClick={() => setMode("edit")}
            >
              <Icons.Pencil aria-hidden />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`${t("inbox.canned.delete")}: ${reply.title}`}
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

function CannedForm({
  initial,
  submitLabel,
  pending,
  error,
  onChange,
  onCancel,
  onSubmit,
}: {
  initial?: CannedReply;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onChange: () => void;
  onCancel?: () => void;
  onSubmit: (
    values: { title: string; body: string },
    reset: () => void,
  ) => void;
}) {
  const { t } = useTranslation("dashboard");
  const titleId = useId();
  const bodyId = useId();
  const errorId = useId();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const values = { title: title.trim(), body: body.trim() };

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!values.title || !values.body || pending) return;
        onSubmit(values, () => {
          setTitle("");
          setBody("");
        });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={titleId}>{t("inbox.canned.titleLabel")}</Label>
        <Input
          id={titleId}
          dir="auto"
          value={title}
          maxLength={100}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            onChange();
          }}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={bodyId}>{t("inbox.canned.bodyLabel")}</Label>
        <Textarea
          id={bodyId}
          dir="auto"
          value={body}
          maxLength={4000}
          className="max-h-40 min-h-20"
          onChange={(e) => {
            setBody(e.target.value);
            onChange();
          }}
        />
      </div>
      {error ? (
        <p id={errorId} role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={!values.title || !values.body || pending}
        >
          {submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" size="sm" variant="outline" onClick={onCancel}>
            {t("inbox.cancel")}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
