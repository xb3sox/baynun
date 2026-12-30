"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { toast } from "@workspace/ui-web/toast";

import { contacts } from "../lib/api";
import { useContactError } from "../lib/use-contact-error";

import type { ContactFilter } from "../lib/state";
import type { ContactSegment } from "../lib/types";

const MAX_NAME = 80;

type SegmentDialogProps = {
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
} & (
  | {
      /** Renames this segment. */
      segment: ContactSegment;
      filter?: undefined;
      rules?: undefined;
      onSaved?: undefined;
    }
  | {
      segment?: undefined;
      /** Saves these rules under a new name. */
      filter: ContactFilter;
      /** The same rules in words, one per line. */
      rules: readonly string[];
      onSaved: (segmentId: string) => void;
    }
);

/** Names a segment: a new one from the rules in use, or one that exists. */
export function SegmentDialog({
  open,
  onOpenChange,
  ...props
}: SegmentDialogProps) {
  const { t } = useTranslation("dashboard");
  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: (next) => onOpenChange(next) }}
      drawer={{ onOpenChange: (next) => onOpenChange(next) }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {props.segment
              ? t("contacts.segments.renameTitle")
              : t("contacts.segments.saveTitle")}
          </ModalTitle>
          {props.segment ? null : (
            <ModalDescription>
              {t("contacts.segments.saveDescription")}
            </ModalDescription>
          )}
        </ModalHeader>
        {/* Inside the popup, so every opening starts with a fresh name. */}
        <SegmentForm {...props} onClose={() => onOpenChange(false)} />
      </ModalContent>
    </Modal>
  );
}

function SegmentForm({
  organizationId,
  segment,
  filter,
  rules,
  onSaved,
  onClose,
}: Pick<
  SegmentDialogProps,
  "organizationId" | "segment" | "filter" | "rules" | "onSaved"
> & { onClose: () => void }) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const contactError = useContactError();
  const [name, setName] = useState(segment?.name ?? "");
  const id = useId();
  const finish = async (title: string, segmentId?: string) => {
    toast.add({ title, type: "success" });
    await queryClient.invalidateQueries({
      queryKey: contacts.queries.segments(organizationId).queryKey,
    });
    if (segmentId) onSaved?.(segmentId);
    onClose();
  };
  const create = useMutation({
    ...contacts.mutations.createSegment,
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: ({ id: segmentId }) =>
      finish(t("contacts.segments.saved"), segmentId),
  });
  const rename = useMutation({
    ...contacts.mutations.updateSegment,
    onError: () => undefined,
    onSuccess: () => finish(t("contacts.segments.renamed")),
  });
  const error = create.error ?? rename.error;
  const isPending = create.isPending || rename.isPending;
  const text = name.trim();

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text || isPending) return;
        if (segment) {
          if (text === segment.name) return onClose();
          rename.mutate({
            organizationId,
            segmentId: segment.id,
            patch: { name: text },
          });
        } else if (filter) {
          create.mutate({ organizationId, name: text, filter });
        }
      }}
    >
      <ModalBody className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id}>{t("contacts.segments.name")}</Label>
          <Input
            id={id}
            dir="auto"
            value={name}
            required
            maxLength={MAX_NAME}
            autoComplete="off"
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            onChange={(event) => setName(event.target.value)}
          />
          {error ? (
            <p
              id={`${id}-error`}
              role="alert"
              className="text-destructive text-sm"
            >
              {contactError(error)}
            </p>
          ) : null}
        </div>
        {rules?.length ? (
          <div className="flex flex-col gap-1.5 text-sm">
            <p className="font-medium">{t("contacts.segments.rules")}</p>
            <ul className="text-muted-foreground flex flex-col gap-1">
              {rules.map((rule) => (
                <li key={rule} className="wrap-anywhere">
                  {rule}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </ModalBody>
      <ModalFooter>
        <ModalClose
          render={
            <Button type="button" variant="outline">
              {t("records.cancel")}
            </Button>
          }
        />
        <Button type="submit" disabled={isPending || !text}>
          {t("common:save")}
        </Button>
      </ModalFooter>
    </form>
  );
}
