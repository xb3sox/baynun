"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";

import { SecretOnce } from "~/modules/common/records/secret-once";

/**
 * The last step of a window that made a secret. Only Done closes that window:
 * once it is gone, nobody can read the secret again.
 */
export function SecretStep({
  title,
  label,
  value,
  onDone,
}: {
  readonly title: string;
  readonly label: string;
  readonly value: string;
  readonly onDone: () => void;
}) {
  const { t } = useTranslation("common");
  return (
    <>
      <ModalHeader>
        <ModalTitle>{title}</ModalTitle>
      </ModalHeader>
      <ModalBody className="min-w-0">
        <SecretOnce label={label} value={value} className="wrap-anywhere" />
      </ModalBody>
      <ModalFooter>
        <Button type="button" onClick={onDone}>
          {t("done")}
        </Button>
      </ModalFooter>
    </>
  );
}
