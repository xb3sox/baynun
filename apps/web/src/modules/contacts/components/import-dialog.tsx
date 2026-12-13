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
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Label } from "@workspace/ui-web/label";
import { toast } from "@workspace/ui-web/toast";

import { RecordsApiError } from "~/modules/common/records/errors";

import { contacts } from "../lib/api";
import { importErrorKey, MAX_IMPORT_BYTES } from "../lib/state";

import type { ImportResult } from "../lib/types";

const SHOWN_ERRORS = 20;

/** Checks a CSV file (dry run), then imports it. */
export function ImportDialog({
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
  const [csv, setCsv] = useState<string | undefined>();
  const [fileError, setFileError] = useState<string | undefined>();
  const [result, setResult] = useState<ImportResult | undefined>();
  const fileId = useId();
  const hintId = useId();

  const run = useMutation({
    ...contacts.mutations.import,
    onSuccess: async (data) => {
      setResult(data);
      if (data.dryRun) return;
      toast.add({ title: t("contacts.import.done"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: contacts.key(organizationId),
      });
    },
  });
  const reset = () => {
    run.reset();
    setResult(undefined);
  };
  const close = () => {
    reset();
    setCsv(undefined);
    setFileError(undefined);
    onOpenChange(false);
  };
  const pickFile = async (file: File | undefined) => {
    reset();
    setCsv(undefined);
    setFileError(undefined);
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setFileError(t("contacts.import.errors.tooLarge"));
      return;
    }
    setCsv(await file.text());
  };
  const requestError =
    run.error instanceof RecordsApiError
      ? t(`contacts.import.errors.${importErrorKey(run.error.code)}`)
      : run.error
        ? t("contacts.import.errors.generic")
        : undefined;
  const isChecked = result?.dryRun === true;
  const isDone = result?.dryRun === false;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("contacts.import.title")}</DialogTitle>
          <DialogDescription>
            {t("contacts.import.description")}
          </DialogDescription>
        </DialogHeader>
        <div
          id={hintId}
          className="text-muted-foreground flex flex-col gap-1 text-sm"
        >
          <p>{t("contacts.import.columns")}</p>
          <p>{t("contacts.import.limits")}</p>
        </div>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!csv) return;
            run.mutate({ organizationId, csv, dryRun: !isChecked });
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fileId}>{t("contacts.import.file")}</Label>
            <Input
              id={fileId}
              type="file"
              accept=".csv,text/csv"
              required
              aria-describedby={hintId}
              onChange={(e) => void pickFile(e.target.files?.[0])}
            />
          </div>
          {fileError || requestError ? (
            <p role="alert" className="text-destructive text-sm">
              {fileError ?? requestError}
            </p>
          ) : null}
          {result ? <ImportSummary result={result} /> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {isDone ? t("contacts.import.close") : t("records.cancel")}
            </Button>
            {isDone ? null : (
              <Button type="submit" disabled={!csv || run.isPending}>
                {isChecked ? (
                  <Icons.Upload aria-hidden />
                ) : (
                  <Icons.Check aria-hidden />
                )}
                {run.isPending
                  ? isChecked
                    ? t("contacts.import.importing")
                    : t("contacts.import.checking")
                  : isChecked
                    ? t("contacts.import.run")
                    : t("contacts.import.check")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ImportSummary({ result }: { result: ImportResult }) {
  const { t, i18n } = useTranslation("dashboard");
  const shown = result.errors.slice(0, SHOWN_ERRORS);
  const more = result.errorCount - shown.length;
  return (
    <div
      role="status"
      className="bg-muted/40 flex flex-col gap-2 rounded-md border p-3 text-sm"
    >
      <p className="font-medium">
        {result.dryRun
          ? t("contacts.import.checked")
          : t("contacts.import.done")}
      </p>
      <p>
        {t("contacts.import.summary", {
          created: result.created,
          updated: result.updated,
          unchanged: result.unchanged,
        })}
      </p>
      {result.ignoredColumns.length > 0 ? (
        <p className="text-muted-foreground">
          {t("contacts.import.ignored", {
            columns: new Intl.ListFormat(i18n.language, {
              type: "unit",
            }).format(result.ignoredColumns),
          })}
        </p>
      ) : null}
      {result.errorCount > 0 ? (
        <>
          <p className="text-destructive">
            {t("contacts.import.errorCount", { count: result.errorCount })}
          </p>
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {shown.map((error) => (
              <li key={`${error.row}-${error.code}-${error.column ?? ""}`}>
                {t("contacts.import.row", { row: error.row })}
                {error.column ? (
                  <>
                    {" · "}
                    <bdi>{error.column}</bdi>
                  </>
                ) : null}
                {": "}
                {t(`contacts.import.errors.${importErrorKey(error.code)}`)}
              </li>
            ))}
          </ul>
          {more > 0 ? (
            <p className="text-muted-foreground">
              {t("contacts.import.moreErrors", { count: more })}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
