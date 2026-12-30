"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { FileRow } from "@workspace/ui-web/file-row";
import { Icons } from "@workspace/ui-web/icons";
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
import { Spinner } from "@workspace/ui-web/spinner";

import { errorKeyOf, RecordsApiError } from "~/modules/common/records/errors";

import { contacts } from "../lib/api";
import { importErrorKey, MAX_IMPORT_BYTES } from "../lib/state";

import type { ImportResult } from "../lib/types";

const SHOWN_ERRORS = 20;

/** Three stages: choose a file, see what it would do, done. */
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
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; csv: string }>();
  const [fileError, setFileError] = useState<string>();
  const [result, setResult] = useState<ImportResult>();

  const run = useMutation({
    ...contacts.mutations.import,
    // Said in place, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: async (data) => {
      setResult(data);
      if (data.dryRun) return;
      await queryClient.invalidateQueries({
        queryKey: contacts.key(organizationId),
      });
    },
  });
  const reset = () => {
    run.reset();
    setResult(undefined);
    setFile(undefined);
    setFileError(undefined);
  };
  const isImporting = run.isPending && !run.variables.dryRun;
  const handleOpenChange = (next: boolean) => {
    // What is being saved cannot be stopped, so its result stays in view.
    if (!next && isImporting) return;
    onOpenChange(next);
  };
  const pickFile = async (picked: File | undefined) => {
    if (!picked) return;
    reset();
    if (picked.size > MAX_IMPORT_BYTES) {
      setFileError(t("contacts.import.errors.tooLarge"));
      return;
    }
    setFile({ name: picked.name, csv: await picked.text() });
  };

  const errorKey = run.error
    ? importErrorKey(
        run.error instanceof RecordsApiError ? run.error.code : undefined,
      )
    : undefined;
  const error =
    fileError ??
    // Not about the file: no connection, too many tries, no permission.
    (errorKey === "generic"
      ? t(`records.${errorKeyOf(run.error)}`)
      : errorKey && t(`contacts.import.errors.${errorKey}`));
  const isDone = result?.dryRun === false;
  const count = result ? result.created + result.updated : 0;
  /** This file will not get in as it is; a failed request may, on a retry. */
  const needsAnotherFile =
    Boolean(fileError) ||
    (result ? count === 0 : false) ||
    (errorKey !== undefined &&
      errorKey !== "generic" &&
      errorKey !== "changed");
  const chooseButton = (variant: "default" | "outline", label: string) => (
    <Button
      type="button"
      variant={variant}
      disabled={run.isPending}
      onClick={() => input.current?.click()}
    >
      {label}
    </Button>
  );

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange: (next) => handleOpenChange(next) }}
      drawer={{ onOpenChange: (next) => handleOpenChange(next) }}
    >
      <ModalContent className="md:max-w-140">
        <ModalHeader>
          <ModalTitle>{t("contacts.import.title")}</ModalTitle>
          {result ? null : (
            <ModalDescription>
              {t("contacts.import.description")}
            </ModalDescription>
          )}
        </ModalHeader>
        <ModalBody className="flex flex-col gap-4">
          <input
            ref={input}
            id="contacts-import-file"
            type="file"
            accept=".csv,text/csv"
            aria-label={t("contacts.import.file")}
            tabIndex={-1}
            className="sr-only"
            onChange={(event) => {
              void pickFile(event.target.files?.[0]);
              // The same file, corrected, can be chosen again.
              event.target.value = "";
            }}
          />
          {result ? null : (
            <div className="text-muted-foreground flex flex-col gap-1 text-[0.8125rem]">
              <p>{t("contacts.import.columns")}</p>
              <p>{t("contacts.import.limits")}</p>
            </div>
          )}
          {file ? <FileRow name={file.name} className="self-start" /> : null}
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
          <div role="status" aria-live="polite" className="empty:hidden">
            {result ? <ImportSummary result={result} count={count} /> : null}
          </div>
        </ModalBody>
        <ModalFooter>
          {isDone ? (
            <ModalClose render={<Button />}>
              {t("contacts.import.close")}
            </ModalClose>
          ) : (
            <>
              {file || error
                ? chooseButton(
                    needsAnotherFile ? "default" : "outline",
                    t("contacts.import.another"),
                  )
                : chooseButton("default", t("contacts.import.choose"))}
              {file && !needsAnotherFile ? (
                <Button
                  type="button"
                  disabled={run.isPending}
                  onClick={() =>
                    run.mutate({
                      organizationId,
                      csv: file.csv,
                      dryRun: !result,
                    })
                  }
                >
                  {run.isPending ? <Spinner /> : null}
                  {run.isPending
                    ? result
                      ? t("contacts.import.importing")
                      : t("contacts.import.checking")
                    : result
                      ? t("contacts.import.runCount", { count })
                      : t("contacts.import.check")}
                </Button>
              ) : null}
            </>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function ImportSummary({
  result,
  count,
}: {
  result: ImportResult;
  count: number;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const shown = result.errors.slice(0, SHOWN_ERRORS);
  const more = result.errorCount - shown.length;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-col gap-1">
        <p className="flex items-center gap-2 font-medium">
          {result.dryRun ? null : (
            <Icons.CircleCheck
              aria-hidden
              className="text-success size-4 shrink-0"
            />
          )}
          {result.dryRun
            ? t("contacts.import.checked")
            : t("contacts.import.done")}
        </p>
        <p className="tabular-nums">
          {t("contacts.import.summary", {
            created: result.created,
            updated: result.updated,
            unchanged: result.unchanged,
          })}
        </p>
        {result.dryRun && count === 0 ? (
          <p>
            {result.unchanged > 0
              ? t("contacts.import.upToDate")
              : t("contacts.import.nothing")}
          </p>
        ) : null}
        {result.ignoredColumns.length > 0 ? (
          <p className="text-muted-foreground">
            {t("contacts.import.ignored", {
              columns: new Intl.ListFormat(i18n.language, {
                type: "unit",
              }).format(result.ignoredColumns),
            })}
          </p>
        ) : null}
      </div>
      {result.errorCount > 0 ? (
        <div className="flex flex-col gap-2 border-t pt-3">
          <p className="font-medium">
            {t("contacts.import.errorCount", { count: result.errorCount })}
          </p>
          <ul
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard scrolls it
            tabIndex={0}
            aria-label={t("contacts.import.errorCount", {
              count: result.errorCount,
            })}
            className="text-muted-foreground focus-visible:outline-ring flex max-h-60 flex-col gap-1.5 overflow-y-auto rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
          >
            {shown.map((error) => (
              <li key={`${error.row}-${error.code}-${error.column ?? ""}`}>
                <span className="text-foreground tabular-nums">
                  {t("contacts.import.row", { row: error.row })}
                  {error.column ? (
                    <>
                      {" · "}
                      <bdi>{error.column}</bdi>
                    </>
                  ) : null}
                </span>{" "}
                {t(`contacts.import.errors.${importErrorKey(error.code)}`)}
              </li>
            ))}
          </ul>
          {more > 0 ? (
            <p className="text-muted-foreground">
              {t("contacts.import.moreErrors", { count: more })}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
