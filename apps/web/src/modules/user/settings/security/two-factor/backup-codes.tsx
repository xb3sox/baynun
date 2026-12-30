"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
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

import { useCopyFeedback } from "~/modules/common/records/use-copy-feedback";

interface BackupCodesDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly codes: readonly string[];
  /** Said while two-factor is being turned on, where this is the last step. */
  readonly step?: string;
}

/** The recovery codes, shown once. A stray click beside it does not close it. */
export const BackupCodesDialog = ({
  open,
  onOpenChange,
  codes,
  step,
}: BackupCodesDialogProps) => {
  const { t } = useTranslation(["common", "auth", "dashboard"]);
  const { state, copy } = useCopyFeedback();
  const text = codes.join("\n");
  const label = t("account.twoFactor.backupCodes.title");

  return (
    <Modal
      open={open}
      dialog={{ onOpenChange, disablePointerDismissal: true }}
      drawer={{ onOpenChange, disablePointerDismissal: true }}
    >
      <ModalContent>
        <ModalHeader>
          {step ? (
            <p className="text-muted-foreground text-[0.8125rem]">{step}</p>
          ) : null}
          <ModalTitle>
            {t("account.twoFactor.backupCodes.save.title")}
          </ModalTitle>
          <ModalDescription className="text-balance">
            {t("account.twoFactor.backupCodes.save.description")}
          </ModalDescription>
        </ModalHeader>

        <ModalBody className="flex flex-col gap-3">
          <ul
            dir="ltr"
            aria-label={label}
            translate="no"
            className="bg-muted/60 grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border p-4 text-center font-mono text-sm"
          >
            {codes.map((code) => (
              <li key={code}>{code}</li>
            ))}
          </ul>
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void copy(text)}
            >
              {state === "copied" ? (
                <Icons.Check aria-hidden className="text-success" />
              ) : (
                <Icons.Copy aria-hidden />
              )}
              {state === "copied" ? t("copied") : t("copy")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => download(text)}
            >
              <Icons.Download aria-hidden />
              {t("download")}
            </Button>
          </div>
          <span role="status" className="sr-only">
            {state === "copied"
              ? t("dashboard:records.copied", { label })
              : null}
          </span>
          {state === "failed" ? (
            <p role="alert" className="text-destructive text-sm">
              {t("dashboard:records.copyFailed")}
            </p>
          ) : null}
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button type="button">
                {t("account.twoFactor.backupCodes.saved")}
              </Button>
            }
          />
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};

function download(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "recovery-codes.txt";
  link.click();
  URL.revokeObjectURL(url);
}
