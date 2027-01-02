import { useMutation } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { admin } from "~/modules/admin/lib/api";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { isolate } from "~/modules/common/records/format";

interface ImpersonateProps {
  readonly id: string;
  readonly name?: string;
}

export const Impersonate = ({ id, name = "" }: ImpersonateProps) => {
  const { t } = useTranslation(["common", "admin"]);

  const impersonate = useMutation({
    ...admin.mutations.users.impersonate,
    onSuccess: () => {
      // The dashboard mounts the impersonation banner (with its End button).
      window.open(pathsConfig.dashboard.user.index, "_blank");
    },
  });

  return (
    <ConfirmDialog
      trigger={
        <Button variant="outline" disabled={impersonate.isPending}>
          <Icons.VenetianMask />
          {t("impersonate")}
        </Button>
      }
      title={t("admin:users.user.impersonate.title", { name: isolate(name) })}
      description={t("admin:users.user.impersonate.description")}
      confirmLabel={t("admin:users.user.impersonate.action")}
      onConfirm={() => impersonate.mutate({ userId: id })}
    />
  );
};
