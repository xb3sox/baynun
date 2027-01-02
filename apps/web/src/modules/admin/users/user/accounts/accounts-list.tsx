"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { SocialProvider } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { capitalize } from "@workspace/shared/utils";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";
import { SocialIcons } from "~/modules/auth/form/social-providers";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { formatDate, isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";

import { errorMessage } from "../../table/error-message";
import { ListCard, ListRow } from "../../table/list-card";
import { SetPasswordModal } from "./set-password";

import type { GetUserAccountsResponse } from "@workspace/api/schema";

type Account = GetUserAccountsResponse["data"][number];

/** How this user can sign in. */
export const AccountsList = ({ id }: { id: string }) => {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const queryClient = useQueryClient();
  const { data: user } = useQuery(admin.queries.users.get({ id }));
  const accountsQuery = admin.queries.users.getAccounts({
    id,
    page: "1",
    perPage: "20",
    sort: JSON.stringify([{ id: "providerId", desc: false }]),
  });
  const query = useQuery(accountsQuery);
  const [removing, setRemoving] = useState<Account | null>(null);
  const [hasPasswordDialog, setPasswordDialog] = useState(false);

  const remove = useMutation({
    ...admin.mutations.users.accounts.delete,
    onError: () => undefined,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountsQuery.queryKey });
      toast.add({
        title: t("admin:users.user.accounts.delete.success"),
        type: "success",
      });
      setRemoving(null);
    },
  });

  const providerName = (providerId: string) =>
    providerId === "credential"
      ? t("common:credential")
      : capitalize(providerId);
  const name = user?.name ?? "";

  return (
    <>
      <ListCard
        title={t("common:accounts")}
        query={query}
        isEmpty={query.data?.data.length === 0}
        emptyText={t("admin:users.user.accounts.empty")}
      >
        {query.data?.data.map((account) => {
          const provider = Object.values(SocialProvider).find(
            (value) => value === account.providerId,
          );
          const Icon = provider ? SocialIcons[provider] : Icons.Lock;

          return (
            <ListRow
              key={account.id}
              icon={<Icon className="size-4" />}
              title={providerName(account.providerId)}
              meta={[
                `${t("common:createdAt")} ${formatDate(account.createdAt, i18n.language)}`,
                `${t("common:updatedAt")} ${formatDate(account.updatedAt, i18n.language)}`,
              ]}
              action={
                <RowMenu name={providerName(account.providerId)}>
                  {account.providerId === "credential" && (
                    <DropdownMenuItem onClick={() => setPasswordDialog(true)}>
                      {t("admin:users.user.accounts.password.update.action")}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => setRemoving(account)}
                  >
                    {t("common:delete")}
                  </DropdownMenuItem>
                </RowMenu>
              }
            />
          );
        })}
      </ListCard>

      {user && hasPasswordDialog && (
        <SetPasswordModal
          user={user}
          onClose={() => setPasswordDialog(false)}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (open) return;
          remove.reset();
          setRemoving(null);
        }}
        destructive
        keepOpen
        pending={remove.isPending}
        error={errorMessage(remove.error, t("common:error.general"))}
        title={t("admin:users.user.accounts.delete.title")}
        description={t("admin:users.user.accounts.delete.description", {
          name: isolate(name),
          provider: providerName(removing?.providerId ?? "credential"),
        })}
        confirmLabel={t("common:delete")}
        onConfirm={() => {
          if (removing) remove.mutate({ accountId: removing.id, id });
        }}
      />
    </>
  );
};
