"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { toast } from "@workspace/ui-web/toast";

import { contacts } from "../lib/api";
import { useContactError } from "../lib/use-contact-error";

import type { ContactFilter } from "../lib/state";

const MAX_NAME = 80;

/** Saves the current toolbar filter as a named segment. */
export function SegmentDialog({
  organizationId,
  filter,
  open,
  onOpenChange,
  onSaved,
}: {
  organizationId: string;
  filter: ContactFilter;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: (segmentId: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const [name, setName] = useState("");
  const nameId = useId();
  const save = useMutation({
    ...contacts.mutations.createSegment,
    onSuccess: async (segment) => {
      toast.add({ title: t("contacts.segments.saved"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.queries.segments(organizationId).queryKey,
      });
      onSaved(segment.id);
      close();
    },
  });
  const close = () => {
    save.reset();
    setName("");
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("contacts.segments.saveTitle")}</DialogTitle>
          <DialogDescription>
            {t("contacts.segments.saveDescription")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            save.mutate({ organizationId, name: name.trim(), filter });
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={nameId}>{t("contacts.segments.name")}</Label>
            <Input
              id={nameId}
              value={name}
              required
              maxLength={MAX_NAME}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {save.error ? (
            <p role="alert" className="text-destructive text-sm">
              {contactError(save.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t("records.cancel")}
            </Button>
            <Button type="submit" disabled={save.isPending || !name.trim()}>
              {t("contacts.segments.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
