"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { authClient } from "~/lib/auth/client";
import { auth } from "~/modules/auth/lib/api";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { formatDate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { RowsSkeleton } from "./rows-skeleton";

export const Passkeys = () => {
  const { t } = useTranslation(["common", "auth"]);
  const { data: session } = authClient.useSession();
  const userId = session?.user.id;
  const queryClient = useQueryClient();
  const query = useQuery({
    ...auth.queries.passkeys.getAll(userId),
    enabled: !!userId,
  });

  const add = useMutation({
    ...auth.mutations.passkeys.add,
    onSuccess: async () => {
      await queryClient.invalidateQueries(auth.queries.passkeys.getAll(userId));
      toast.add({ title: t("account.passkeys.add.success"), type: "success" });
    },
    // Shown under the button. Closing the browser's own box lands here too.
    onError: () => undefined,
  });

  const passkeys = query.data ?? [];

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("account.passkeys.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("account.passkeys.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent className="flex flex-col items-start gap-3">
        {query.isPending ? (
          <div className="w-full">
            <RowsSkeleton />
          </div>
        ) : !query.data ? (
          <LoadErrorRow
            title={t("account.loadError")}
            retryLabel={t("tryAgain")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <>
            {passkeys.length > 0 ? (
              <ul className="divide-border flex w-full flex-col divide-y">
                {passkeys.map((passkey) => (
                  <PasskeyRow
                    key={passkey.id}
                    passkey={passkey}
                    onRemoved={() =>
                      queryClient.invalidateQueries(
                        auth.queries.passkeys.getAll(userId),
                      )
                    }
                  />
                ))}
              </ul>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={add.isPending}
              onClick={() => add.mutate()}
            >
              {add.isPending ? <Spinner /> : <Icons.Plus aria-hidden />}
              {t("account.passkeys.add.cta")}
            </Button>
            {add.isError ? (
              <p role="alert" className="text-destructive text-sm">
                {t("account.passkeys.add.error")}
              </p>
            ) : null}
          </>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
};

function PasskeyRow({
  passkey,
  onRemoved,
}: {
  passkey: {
    id: string;
    name?: string;
    deviceType: string;
    createdAt: Date;
  };
  onRemoved: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation(["common", "auth"]);
  const [isOpen, setIsOpen] = useState(false);
  const remove = useMutation({
    ...auth.mutations.passkeys.delete,
    onSuccess: async () => {
      setIsOpen(false);
      toast.add({
        title: t("account.passkeys.remove.success"),
        type: "success",
      });
      await onRemoved();
    },
    // The dialog says it.
    onError: () => undefined,
  });
  const kind =
    passkey.deviceType === "multiDevice"
      ? t("account.passkeys.type.multiDevice")
      : t("account.passkeys.type.singleDevice");
  const added = t("account.passkeys.addedAt", {
    date: formatDate(passkey.createdAt, i18n.language),
  });
  const name = passkey.name ?? kind;

  return (
    <li className="flex min-h-14 min-w-0 items-center gap-3 py-2.5">
      <Icons.Key
        aria-hidden
        className="text-muted-foreground size-4 shrink-0"
      />
      <div className="min-w-0 flex-1 text-sm">
        <p className="truncate font-medium">
          <bdi>{name}</bdi>
        </p>
        <p className="text-muted-foreground flex min-w-0 flex-wrap gap-x-3">
          {passkey.name ? <span>{kind}</span> : null}
          <span>{added}</span>
        </p>
      </div>
      <ConfirmDialog
        trigger={
          <Button
            type="button"
            variant="ghost"
            className="-me-3"
            aria-label={t("account.passkeys.remove.label", { name })}
          >
            {t("remove")}
          </Button>
        }
        open={isOpen}
        onOpenChange={(open) => {
          setIsOpen(open);
          if (open) remove.reset();
        }}
        title={t("account.passkeys.remove.cta")}
        description={t("account.passkeys.remove.disclaimer")}
        confirmLabel={t("account.passkeys.remove.cta")}
        destructive
        keepOpen
        pending={remove.isPending}
        error={remove.isError ? t("account.actionError") : null}
        onConfirm={() => remove.mutate({ id: passkey.id })}
      />
    </li>
  );
}
