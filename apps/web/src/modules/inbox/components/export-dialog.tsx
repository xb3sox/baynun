"use client";

import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { ChoiceChips } from "@workspace/ui-web/choice-chips";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { Switch } from "@workspace/ui-web/switch";

import { useErrorMessage, useInboxMutations } from "../lib/use-inbox-mutations";

const FORMATS = ["json", "csv"] as const;

/** Downloads one conversation as JSON or CSV, optionally with internal notes. */
export function ExportDialog({
  organizationId,
  conversationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  conversationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const { exportConversation } = useInboxMutations(organizationId);
  const message = useErrorMessage();
  const [format, setFormat] = useState<(typeof FORMATS)[number]>("json");
  const [notes, setNotes] = useState(false);
  const formatId = useId();
  const notesId = useId();
  const notesHintId = useId();
  const errorId = useId();
  const { error, isPending } = exportConversation;
  // Every way of closing clears a previous error.
  const close = () => {
    exportConversation.reset();
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("inbox.export.title")}</DialogTitle>
          <DialogDescription>{t("inbox.export.description")}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            exportConversation.mutate(
              { organizationId, conversationId, format, notes },
              { onSuccess: close },
            );
          }}
        >
          <div className="flex flex-col gap-2">
            <span id={formatId} className="text-sm leading-none font-medium">
              {t("inbox.export.format")}
            </span>
            <ChoiceChips
              labelledBy={formatId}
              value={format}
              onChange={setFormat}
              options={FORMATS.map((value) => ({
                value,
                label: t(`inbox.export.${value}`),
              }))}
            />
          </div>
          <SettingRow
            className="min-h-0 py-0 not-last:border-b-0"
            label={t("inbox.export.notes")}
            description={t("inbox.export.notesHint")}
            htmlFor={notesId}
            descriptionId={notesHintId}
          >
            <Switch
              id={notesId}
              checked={notes}
              onCheckedChange={setNotes}
              aria-describedby={notesHintId}
            />
          </SettingRow>
          {error ? (
            <p id={errorId} role="alert" className="text-destructive text-sm">
              {message(error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t("inbox.cancel")}
            </Button>
            <Button type="submit" disabled={isPending}>
              <Icons.Download aria-hidden />
              {isPending
                ? t("inbox.export.preparing")
                : t("inbox.export.download")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
