import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";

import { passwordSchema } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { PasswordInput } from "@workspace/ui-web/input";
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
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { isolate } from "~/modules/common/records/format";

import { errorMessage } from "../../table/error-message";

interface SetPasswordModalProps {
  readonly user: { id: string; name: string };
  readonly onClose: () => void;
}

export const SetPasswordModal = ({ user, onClose }: SetPasswordModalProps) => {
  const { t } = useTranslation(["common", "admin", "auth"]);
  const formId = useId();
  const [password, setPassword] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);

  const save = useMutation({
    ...admin.mutations.users.setPassword,
    onError: () => undefined,
    onSuccess: () => {
      toast.add({
        title: t("admin:users.user.accounts.password.update.success"),
        type: "success",
      });
      onClose();
    },
  });

  const handleOpenChange = (open: boolean) => {
    if (!open && !save.isPending) onClose();
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    const parsed = passwordSchema.safeParse({ password });
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? "";
      setInvalid(message);
      return;
    }
    setInvalid(null);
    save.mutate({ userId: user.id, newPassword: parsed.data.password });
  };

  const failure = errorMessage(save.error, t("common:error.general"));

  return (
    <Modal
      open
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent>
        <ModalHeader className="max-md:items-start max-md:text-start">
          <ModalTitle>
            {t("admin:users.user.accounts.password.update.title", {
              name: isolate(user.name),
            })}
          </ModalTitle>
          <ModalDescription>
            {t("admin:users.user.accounts.password.update.description", {
              name: isolate(user.name),
            })}
          </ModalDescription>
        </ModalHeader>
        <ModalBody>
          <form
            id={formId}
            noValidate
            onSubmit={handleSubmit}
            className="flex flex-col gap-4"
          >
            <Field data-invalid={!!invalid}>
              <FieldLabel htmlFor={`${formId}-password`}>
                {t("auth:newPassword")}
              </FieldLabel>
              <PasswordInput
                id={`${formId}-password`}
                autoComplete="new-password"
                aria-invalid={!!invalid}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              {invalid && <FieldError errors={[{ message: invalid }]} />}
            </Field>
            {failure && (
              <p role="alert" className="text-destructive text-sm">
                {failure}
              </p>
            )}
          </form>
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button type="button" variant="outline" disabled={save.isPending}>
                {t("common:cancel")}
              </Button>
            }
          />
          <Button type="submit" form={formId} disabled={save.isPending}>
            {save.isPending && <Spinner />}
            {t("admin:users.user.accounts.password.update.action")}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
