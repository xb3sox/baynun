import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { admin } from "~/modules/admin/lib/api";
import { errorMessage } from "~/modules/admin/users/table/error-message";
import { isolate } from "~/modules/common/records/format";
import { TypedConfirmDialog } from "~/modules/common/typed-confirm/typed-confirm-dialog";

interface DeleteProps {
  readonly organization: { id: string; name: string };
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export const DeleteOrganization = ({
  organization,
  open,
  onOpenChange,
}: DeleteProps) => {
  const { t } = useTranslation(["common", "admin"]);
  const router = useRouter();

  const remove = useMutation({
    ...admin.mutations.organizations.delete,
    // Said in the dialog, so the shared error message stays out.
    onError: () => undefined,
    onSuccess: () => {
      toast.add({
        title: t("admin:organizations.organization.delete.success"),
        type: "success",
      });
      router.replace(pathsConfig.admin.organizations.index);
    },
  });

  return (
    <TypedConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) remove.reset();
        onOpenChange(next);
      }}
      title={t("admin:organizations.organization.delete.title", {
        name: isolate(organization.name),
      })}
      description={t("admin:organizations.organization.delete.disclaimer")}
      phrase={organization.name}
      confirmLabel={t("admin:organizations.organization.delete.action")}
      pending={remove.isPending || remove.isSuccess}
      error={errorMessage(remove.error, t("common:error.general"))}
      onConfirm={() => remove.mutate({ id: organization.id })}
    />
  );
};
