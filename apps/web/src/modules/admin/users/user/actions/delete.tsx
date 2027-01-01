import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { admin } from "~/modules/admin/lib/api";
import { isolate } from "~/modules/common/records/format";
import { TypedConfirmDialog } from "~/modules/common/typed-confirm/typed-confirm-dialog";

import { errorMessage } from "../../table/error-message";

interface DeleteUserProps {
  readonly user: { id: string; name: string; email: string };
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export const DeleteUser = ({ user, open, onOpenChange }: DeleteUserProps) => {
  const { t } = useTranslation(["common", "admin"]);
  const router = useRouter();

  const remove = useMutation({
    ...admin.mutations.users.delete,
    // Said in the dialog, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: () => {
      toast.add({
        title: t("admin:users.user.delete.success"),
        type: "success",
      });
      router.replace(pathsConfig.admin.users.index);
    },
  });

  return (
    <TypedConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) remove.reset();
        onOpenChange(next);
      }}
      title={t("admin:users.user.delete.title", { name: isolate(user.name) })}
      description={t("admin:users.user.delete.disclaimer")}
      phrase={user.email}
      confirmLabel={t("admin:users.user.delete.action")}
      pending={remove.isPending || remove.isSuccess}
      error={errorMessage(remove.error, t("common:error.general"))}
      onConfirm={() => remove.mutate({ userId: user.id })}
    />
  );
};
