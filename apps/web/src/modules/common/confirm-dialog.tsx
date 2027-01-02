"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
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

/**
 * Asks before one action, in place of the browser's own box. Pass `trigger`
 * to open it from a button, or `open` and `onOpenChange` to open it from a
 * menu. It closes on confirm; with `keepOpen` it waits for the caller, shows
 * `pending` and `error`, and the caller closes it when the work is done.
 * When a mistake would lose a lot, use `TypedConfirmDialog`.
 */
export function ConfirmDialog({
  trigger,
  open: controlledOpen,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = false,
  pending = false,
  keepOpen = false,
  error,
  onConfirm,
}: {
  trigger?: React.ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  pending?: boolean;
  keepOpen?: boolean;
  error?: string | null;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("common");
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;

  const handleOpenChange = (next: boolean) => {
    if (keepOpen && pending && !next) return;
    setUncontrolledOpen(next);
    onOpenChange?.(next);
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
        {error ? (
          <ModalBody>
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          </ModalBody>
        ) : null}
        <ModalFooter>
          <ModalClose
            render={
              <Button
                type="button"
                variant="outline"
                disabled={keepOpen && pending}
              >
                {cancelLabel ?? t("cancel")}
              </Button>
            }
          />
          <Button
            type="button"
            variant={destructive ? "destructive" : "default"}
            disabled={pending}
            onClick={() => {
              if (!keepOpen) handleOpenChange(false);
              onConfirm();
            }}
          >
            {pending ? <Spinner /> : null}
            {confirmLabel}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
