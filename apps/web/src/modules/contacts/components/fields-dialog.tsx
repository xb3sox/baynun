"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { contacts } from "../lib/api";
import { FIELD_TYPES } from "../lib/state";
import { useContactError } from "../lib/use-contact-error";
import { FilterSelect } from "./filter-select";

import type { FieldType } from "../lib/state";

const KEY_PATTERN = "[a-z][a-z0-9_]{0,39}";

/** Admins add and delete the workspace's custom contact fields. */
export function FieldsDialog({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const fields = useQuery({
    ...contacts.queries.fields(organizationId),
    enabled: open,
  });
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const [options, setOptions] = useState("");
  const keyId = useId();
  const keyHintId = useId();
  const labelId = useId();
  const optionsId = useId();
  const optionsHintId = useId();

  // A field changes the list's columns and every contact's values.
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: contacts.key(organizationId) });
  const create = useMutation({
    ...contacts.mutations.createField,
    onSuccess: async () => {
      toast.add({ title: t("contacts.fields.added"), type: "success" });
      setKey("");
      setLabel("");
      setType("text");
      setOptions("");
      await refresh();
    },
  });
  const remove = useMutation({
    ...contacts.mutations.deleteField,
    onSuccess: async () => {
      toast.add({ title: t("contacts.fields.deleted"), type: "success" });
      await refresh();
    },
    onError: (error) =>
      toast.add({ title: contactError(error), type: "error" }),
  });
  const close = () => {
    create.reset();
    onOpenChange(false);
  };
  const choices = options
    .split("\n")
    .map((option) => option.trim())
    .filter(Boolean);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("contacts.fields.title")}</DialogTitle>
          <DialogDescription>
            {t("contacts.fields.description")}
          </DialogDescription>
        </DialogHeader>

        {fields.data && fields.data.length > 0 ? (
          <ul className="flex flex-col divide-y rounded-md border">
            {fields.data.map((field) => (
              <li key={field.id} className="flex items-center gap-3 px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">
                    {field.label}
                  </span>
                  <span className="text-muted-foreground truncate text-xs">
                    <bdi dir="ltr">{field.key}</bdi>
                    {" · "}
                    {t(`contacts.fields.types.${field.type}`)}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`${t("contacts.fields.delete")}: ${field.label}`}
                  disabled={remove.isPending}
                  onClick={() => {
                    if (
                      window.confirm(
                        t("contacts.fields.deleteConfirm", {
                          label: field.label,
                        }),
                      )
                    ) {
                      remove.mutate({ organizationId, fieldId: field.id });
                    }
                  }}
                >
                  <Icons.Trash aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        ) : fields.isSuccess ? (
          <p className="text-muted-foreground text-sm">
            {t("contacts.fields.empty")}
          </p>
        ) : null}

        <form
          className="flex flex-col gap-4 border-t pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate({
              organizationId,
              field: {
                key: key.trim(),
                label: label.trim(),
                type,
                options: type === "select" ? choices : [],
              },
            });
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={labelId}>{t("contacts.fields.label")}</Label>
              <Input
                id={labelId}
                value={label}
                required
                maxLength={60}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={keyId}>{t("contacts.fields.key")}</Label>
              <Input
                id={keyId}
                dir="ltr"
                value={key}
                required
                pattern={KEY_PATTERN}
                maxLength={40}
                aria-describedby={keyHintId}
                onChange={(e) => setKey(e.target.value.toLowerCase())}
              />
              <p id={keyHintId} className="text-muted-foreground text-xs">
                {t("contacts.fields.keyHint")}
              </p>
            </div>
          </div>
          <FilterSelect
            id="contact-field-type"
            label={t("contacts.fields.type")}
            value={type}
            onChange={(value) =>
              setType(FIELD_TYPES.find((option) => option === value) ?? "text")
            }
            items={FIELD_TYPES.map((option) => ({
              value: option,
              label: t(`contacts.fields.types.${option}`),
            }))}
          />
          {type === "select" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={optionsId}>{t("contacts.fields.options")}</Label>
              <Textarea
                id={optionsId}
                value={options}
                rows={4}
                required
                aria-describedby={optionsHintId}
                onChange={(e) => setOptions(e.target.value)}
              />
              <p id={optionsHintId} className="text-muted-foreground text-xs">
                {t("contacts.fields.optionsHint")}
              </p>
            </div>
          ) : null}
          {create.error ? (
            <p role="alert" className="text-destructive text-sm">
              {contactError(create.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t("records.cancel")}
            </Button>
            <Button type="submit" disabled={create.isPending}>
              <Icons.Plus aria-hidden />
              {t("contacts.fields.add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
