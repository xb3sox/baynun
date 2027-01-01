"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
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
import { Skeleton } from "@workspace/ui-web/skeleton";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LtrValue } from "~/modules/common/records/values";

import { contacts } from "../lib/api";
import { useContactError } from "../lib/use-contact-error";
import { FieldForm } from "./field-form";

import type { ContactFieldDef } from "../lib/types";

const NEW = "new";

/** Admins add, edit, order and delete the workspace's own contact fields. */
export function FieldsSheet({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Sheet open={open} onOpenChange={(next) => onOpenChange(next)}>
      <SheetContent size="sm">
        <SheetHeader>
          <SheetTitle>{t("contacts.fields.title")}</SheetTitle>
          <SheetDescription>
            {t("contacts.fields.description")}
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="pb-6">
          <Fields organizationId={organizationId} />
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function Fields({ organizationId }: { organizationId: string }) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const query = useQuery(contacts.queries.fields(organizationId));
  /** The one form that is open: a field's id, or `NEW`. */
  const [editing, setEditing] = useState<string | undefined>();
  const [deleting, setDeleting] = useState<ContactFieldDef | undefined>();

  // A field is on every contact too, so all of them load again.
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: contacts.key(organizationId) });
  const handleSaved = async (title: string) => {
    toast.add({ title, type: "success" });
    setEditing(undefined);
    await refresh();
  };
  const move = useMutation({
    ...contacts.mutations.orderFields,
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
    onSettled: refresh,
  });
  const remove = useMutation({
    ...contacts.mutations.deleteField,
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async () => {
      toast.add({ title: t("contacts.fields.deleted"), type: "success" });
      setDeleting(undefined);
      await refresh();
    },
  });

  if (query.isPending) {
    return (
      <div role="status" className="flex flex-col gap-5 pt-2">
        <span className="sr-only">{t("records.loading")}</span>
        {Array.from({ length: 3 }, (_, index) => (
          <div key={index} className="flex flex-col gap-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-20" />
          </div>
        ))}
      </div>
    );
  }
  if (!query.data) {
    return (
      <ErrorRetry
        title={t("contacts.fields.listError")}
        description={t("loadError.fix")}
        retryLabel={t("records.retry")}
        onRetry={() => void query.refetch()}
      />
    );
  }

  // A move shows at once, while it is being saved.
  const fields = move.isPending ? move.variables.fields : query.data;
  const swap = (index: number, by: 1 | -1) => {
    const ordered = [...fields];
    const [field] = ordered.splice(index, 1);
    if (!field) return;
    ordered.splice(index + by, 0, field);
    move.mutate({ organizationId, fields: ordered });
  };

  return (
    <>
      {fields.length > 0 ? (
        <ul
          aria-label={t("contacts.fields.title")}
          className="divide-border -mt-2 divide-y"
        >
          {fields.map((field, index) =>
            editing === field.id ? (
              <li key={field.id} className="py-4">
                <FieldForm
                  organizationId={organizationId}
                  field={field}
                  onSaved={() => handleSaved(t("contacts.fields.updated"))}
                  onCancel={() => setEditing(undefined)}
                />
              </li>
            ) : (
              <li key={field.id} className="flex items-center gap-3 py-2.5">
                <div className="flex min-w-0 flex-1 flex-col">
                  <bdi
                    className="max-w-full self-start truncate font-medium"
                    title={field.label}
                  >
                    {field.label}
                  </bdi>
                  <span className="text-muted-foreground flex min-w-0 gap-1.5 text-[0.8125rem]">
                    <span className="shrink-0">
                      {t(`contacts.fields.types.${field.type}`)}
                    </span>
                    <span aria-hidden>·</span>
                    <LtrValue className="truncate">{field.key}</LtrValue>
                  </span>
                </div>
                <RowMenu name={field.label}>
                  <DropdownMenuItem onClick={() => setEditing(field.id)}>
                    <Icons.Pencil aria-hidden />
                    {t("common:edit")}
                  </DropdownMenuItem>
                  {index > 0 ? (
                    <DropdownMenuItem
                      disabled={move.isPending}
                      onClick={() => swap(index, -1)}
                    >
                      <Icons.ArrowUp aria-hidden />
                      {t("contacts.fields.moveUp")}
                    </DropdownMenuItem>
                  ) : null}
                  {index < fields.length - 1 ? (
                    <DropdownMenuItem
                      disabled={move.isPending}
                      onClick={() => swap(index, 1)}
                    >
                      <Icons.ArrowDown aria-hidden />
                      {t("contacts.fields.moveDown")}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      remove.reset();
                      setDeleting(field);
                    }}
                  >
                    <Icons.Trash aria-hidden />
                    {t("contacts.fields.delete")}
                  </DropdownMenuItem>
                </RowMenu>
              </li>
            ),
          )}
        </ul>
      ) : editing === NEW ? null : (
        <p className="text-muted-foreground">{t("contacts.fields.empty")}</p>
      )}

      {editing === NEW ? (
        <FieldForm
          organizationId={organizationId}
          takenKeys={fields.map(({ key }) => key)}
          onSaved={() => handleSaved(t("contacts.fields.added"))}
          onCancel={() => setEditing(undefined)}
        />
      ) : editing ? null : (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={() => setEditing(NEW)}
        >
          <Icons.Plus aria-hidden />
          {t("contacts.fields.add")}
        </Button>
      )}

      <ConfirmDialog
        open={deleting !== undefined}
        onOpenChange={(next) => {
          if (!next) setDeleting(undefined);
        }}
        title={t("contacts.fields.deleteTitle")}
        description={t("contacts.fields.deleteConfirm", {
          label: isolate(deleting?.label ?? ""),
        })}
        confirmLabel={t("contacts.fields.delete")}
        destructive
        keepOpen
        pending={remove.isPending}
        error={remove.error ? contactError(remove.error) : null}
        onConfirm={() => {
          if (deleting) remove.mutate({ organizationId, fieldId: deleting.id });
        }}
      />
    </>
  );
}
