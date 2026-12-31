"use client";

import { useRef } from "react";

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

/**
 * Asks before a conversation goes back to the agent while the customer's last
 * message is open (issue #1254): the agent answers only new messages.
 */
export function HandBackDialog({
  open,
  onOpenChange,
  onReply,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReply: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("dashboard");
  // The choice runs once the dialog has closed and given the focus back, so
  // the reply box (or the next action) can take it.
  const afterClose = useRef<(() => void) | null>(null);
  const replying = useRef(false);
  const choose = (run: () => void) => {
    afterClose.current = run;
    replying.current = run === onReply;
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) {
          replying.current = false;
          return;
        }
        const run = afterClose.current;
        afterClose.current = null;
        run?.();
      }}
    >
      <DialogContent
        // "Reply first" moves the focus itself: the dialog must not take it
        // back to the button that opened it.
        finalFocus={() => !replying.current}
      >
        <DialogHeader>
          <DialogTitle>{t("inbox.handBack.title")}</DialogTitle>
          <DialogDescription>
            {t("inbox.handBack.description")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => choose(onConfirm)}>
            {t("inbox.handBack.confirm")}
          </Button>
          <Button onClick={() => choose(onReply)}>
            {t("inbox.handBack.reply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
