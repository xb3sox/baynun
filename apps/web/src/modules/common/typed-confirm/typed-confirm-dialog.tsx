"use client";

import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";

import { confirmationPhrase, matchesConfirmation } from "./matches";

/**
 * The one confirmation for destructive actions: the person types `phrase`
 * (a workspace name, a member's email) before the action button unlocks.
 * Pass `trigger` to open it from a button, or `open` and `onOpenChange` to
 * open it from elsewhere (a dropdown item). It stays open while `pending`,
 * so the caller closes it from the mutation's success handler.
 */
export function TypedConfirmDialog({
  trigger,
  open: controlledOpen,
  onOpenChange,
  title,
  description,
  phrase: preferredPhrase,
  confirmLabel,
  pending = false,
  error,
  onConfirm,
}: {
  trigger?: React.ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description: string;
  phrase: string;
  confirmLabel: string;
  pending?: boolean;
  /** Why the last attempt failed, shown in the dialog. */
  error?: string | null;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("common");
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const open = controlledOpen ?? uncontrolledOpen;
  const phrase = confirmationPhrase(
    preferredPhrase,
    t("typedConfirm.fallback"),
  );
  const matches = matchesConfirmation(typed, phrase);

  const handleOpenChange = (next: boolean) => {
    if (pending && !next) return;
    if (!next) setTyped("");
    setUncontrolledOpen(next);
    onOpenChange?.(next);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!matches || pending) return;
    onConfirm();
  };

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      {trigger ? <ModalTrigger render={trigger} /> : null}
      <ModalContent>
        <ModalHeader>
          <ModalTitle>{title}</ModalTitle>
          <ModalDescription className="whitespace-pre-line">
            {description}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <form id={`${inputId}-form`} onSubmit={handleSubmit}>
            <Field>
              <FieldLabel htmlFor={inputId} className="flex-wrap gap-1">
                {t("typedConfirm.label")}{" "}
                <bdi className="bg-muted rounded px-1 font-mono font-semibold">
                  {phrase}
                </bdi>
              </FieldLabel>
              <Input
                id={inputId}
                dir="auto"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                aria-describedby={error ? `${hintId} ${errorId}` : hintId}
                disabled={pending}
              />
              <FieldDescription id={hintId}>
                {t("typedConfirm.hint")}
              </FieldDescription>
            </Field>
            {error ? (
              <p
                id={errorId}
                role="alert"
                className="text-destructive mt-3 text-sm"
              >
                {error}
              </p>
            ) : null}
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button type="button" variant="outline" disabled={pending}>
                {t("cancel")}
              </Button>
            }
          />
          <Button
            type="submit"
            form={`${inputId}-form`}
            variant="destructive"
            disabled={!matches || pending}
          >
            {pending ? <Spinner /> : null}
            {confirmLabel}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
