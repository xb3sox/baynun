"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { authConfig } from "~/config/auth";
import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import {
  PROVIDER_NAMES,
  SocialIcons,
} from "~/modules/auth/form/social-providers";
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

import type { SocialProvider } from "@workspace/auth";

interface AccountsProps {
  /** Providers configured on the server: only these offer "connect". */
  readonly connectable: readonly SocialProvider[];
}

interface Account {
  id: string;
  providerId: string;
  updatedAt: Date;
}

/** Google and the like, as a way to sign in. One row per provider. */
export const Accounts = ({ connectable }: AccountsProps) => {
  const { t } = useTranslation(["common", "auth"]);
  const { data: session } = authClient.useSession();
  const userId = session?.user.id;
  const query = useQuery({
    ...auth.queries.accounts.getAll(userId),
    enabled: !!userId,
  });

  const accounts = query.data ?? [];
  const connected = accounts.flatMap((account) => {
    const provider = authConfig.providers.oAuth.find(
      (id) => id === account.providerId,
    );
    return provider ? [{ provider, account }] : [];
  });
  const missing = connectable.filter(
    (provider) => !connected.some((row) => row.provider === provider),
  );

  // Nothing is connected and nothing can be: no empty section for it.
  if (connectable.length === 0 && connected.length === 0) return null;

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("account.accounts.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("account.accounts.description")} {t("account.accounts.info")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent>
        {query.isPending ? (
          <RowsSkeleton rows={connectable.length} />
        ) : !query.data ? (
          <LoadErrorRow
            title={t("account.loadError")}
            retryLabel={t("tryAgain")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <ul className="divide-border flex flex-col divide-y">
            {connected.map(({ provider, account }) => (
              <Connected
                key={account.id}
                provider={provider}
                account={account}
                isOnlyWay={accounts.length === 1}
                userId={userId}
              />
            ))}
            {missing.map((provider) => (
              <NotConnected
                key={provider}
                provider={provider}
                userId={userId}
              />
            ))}
          </ul>
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
};

function ProviderRow({
  provider,
  note,
  children,
}: {
  provider: SocialProvider;
  note: string;
  children?: React.ReactNode;
}) {
  const Icon = SocialIcons[provider];
  return (
    <li className="flex min-h-14 min-w-0 items-center gap-3 py-2.5">
      <Icon aria-hidden className="size-5 shrink-0" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium" translate="no">
          {PROVIDER_NAMES[provider]}
        </p>
        <p className="text-muted-foreground">{note}</p>
      </div>
      {children}
    </li>
  );
}

function Connected({
  provider,
  account,
  isOnlyWay,
  userId,
}: {
  provider: SocialProvider;
  account: Account;
  isOnlyWay: boolean;
  userId: string | undefined;
}) {
  const { t, i18n } = useTranslation(["common", "auth"]);
  const queryClient = useQueryClient();
  const [isOpen, setIsOpen] = useState(false);
  const name = PROVIDER_NAMES[provider];
  const disconnect = useMutation({
    ...auth.mutations.accounts.disconnect,
    onSuccess: async () => {
      setIsOpen(false);
      toast.add({
        title: t("account.accounts.disconnect.success", { provider: name }),
        type: "success",
      });
      await queryClient.invalidateQueries(auth.queries.accounts.getAll(userId));
    },
    // The dialog says it.
    onError: () => undefined,
  });

  return (
    <ProviderRow
      provider={provider}
      note={
        // Why there is no button: without it they could never come back.
        isOnlyWay
          ? t("account.accounts.onlyWay")
          : t("account.accounts.connectedAt", {
              date: formatDate(account.updatedAt, i18n.language),
            })
      }
    >
      {isOnlyWay ? null : (
        <ConfirmDialog
          trigger={
            <Button
              type="button"
              variant="ghost"
              className="-me-3"
              aria-label={t("account.accounts.disconnect.cta", {
                provider: name,
              })}
            >
              {t("disconnect")}
            </Button>
          }
          open={isOpen}
          onOpenChange={(open) => {
            setIsOpen(open);
            if (open) disconnect.reset();
          }}
          title={t("account.accounts.disconnect.cta", { provider: name })}
          description={t("account.accounts.disconnect.disclaimer", {
            provider: name,
          })}
          confirmLabel={t("disconnect")}
          destructive
          keepOpen
          pending={disconnect.isPending}
          error={disconnect.isError ? t("account.actionError") : null}
          onConfirm={() => disconnect.mutate({ accountId: account.id })}
        />
      )}
    </ProviderRow>
  );
}

function NotConnected({
  provider,
  userId,
}: {
  provider: SocialProvider;
  userId: string | undefined;
}) {
  const { t } = useTranslation(["common", "auth"]);
  const queryClient = useQueryClient();
  const name = PROVIDER_NAMES[provider];
  const connect = useMutation({
    ...auth.mutations.accounts.connect,
    onSuccess: async () => {
      await queryClient.invalidateQueries(auth.queries.accounts.getAll(userId));
      toast.add({
        title: t("account.accounts.connect.success", { provider: name }),
        type: "success",
      });
    },
  });

  return (
    <ProviderRow provider={provider} note={t("account.accounts.notConnected")}>
      <Button
        type="button"
        variant="outline"
        disabled={connect.isPending}
        aria-label={t("account.accounts.connect.label", { provider: name })}
        onClick={() =>
          connect.mutate({
            provider,
            callbackURL: pathsConfig.dashboard.user.settings.security,
            errorCallbackURL: pathsConfig.auth.error,
          })
        }
      >
        {connect.isPending ? <Spinner /> : null}
        {t("connect")}
      </Button>
    </ProviderRow>
  );
}
