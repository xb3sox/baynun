"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";

interface EditSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly size?: "md" | "lg";
  /** Closing asks first. */
  readonly isDirty: boolean;
  readonly isPending: boolean;
  readonly error?: string | null;
  readonly saveLabel?: string;
  /** Id of the control to come back to, when a menu opened the sheet. */
  readonly returnTo?: string;
  /** Id of the field to start in; the first one without it. */
  readonly focusFirst?: string;
  readonly onSubmit: () => void;
  readonly children: React.ReactNode;
}

/** A form in a side sheet: one Save, and a question before edits are lost. */
export function EditSheet({
  open,
  onClose,
  title,
  description,
  size = "md",
  isDirty,
  isPending,
  error,
  saveLabel,
  returnTo,
  focusFirst,
  onSubmit,
  children,
}: EditSheetProps) {
  const { t } = useTranslation("common");
  const [isAsking, setIsAsking] = useState(false);
  const leave = () => {
    if (isPending) return;
    if (isDirty) setIsAsking(true);
    else onClose();
  };

  return (
    <Sheet open={open} onOpenChange={(next) => !next && leave()}>
      <SheetContent
        size={size}
        initialFocus={
          focusFirst
            ? () => document.getElementById(focusFirst) ?? true
            : undefined
        }
        finalFocus={
          returnTo ? () => document.getElementById(returnTo) ?? true : undefined
        }
      >
        <SheetHeader>
          <SheetTitle className="text-base font-semibold">{title}</SheetTitle>
          {description ? (
            <SheetDescription>{description}</SheetDescription>
          ) : null}
        </SheetHeader>
        <form
          method="post"
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            // A form in a portal still belongs to the page's own form.
            event.stopPropagation();
            if (!isPending) onSubmit();
          }}
        >
          <SheetBody>{children}</SheetBody>
          <SheetFooter className="gap-3 border-t">
            {error ? (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            ) : null}
            <div className="flex gap-2 max-sm:*:flex-1">
              <Button type="submit" disabled={isPending} focusableWhenDisabled>
                {isPending ? <Spinner aria-hidden /> : null}
                {saveLabel ?? t("ui.saveChanges")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={isPending}
                onClick={leave}
              >
                {t("cancel")}
              </Button>
            </div>
          </SheetFooter>
        </form>
      </SheetContent>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("ui.leaveTitle")}
        description={t("ui.leaveDescription")}
        confirmLabel={t("ui.leave")}
        cancelLabel={t("ui.keepEditing")}
        destructive
        keepOpen
        onConfirm={() => {
          setIsAsking(false);
          onClose();
        }}
      />
      <LeaveGuard isDirty={open && isDirty} />
    </Sheet>
  );
}
