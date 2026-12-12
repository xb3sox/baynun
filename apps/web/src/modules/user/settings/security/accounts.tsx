"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Modal,
  ModalTrigger,
  ModalContent,
  ModalHeader,
  ModalTitle,
  ModalDescription,
  ModalFooter,
  ModalClose,
} from "@workspace/ui-web/modal";
import { Skeleton } from "@workspace/ui-web/skeleton";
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
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardFooter,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";

import type { SocialProvider } from "@workspace/auth";

interface AccountsProps {
  /** Providers configured on the server: only these offer "connect". */
  readonly connectable: readonly SocialProvider[];
}

export const Accounts = ({ connectable }: AccountsProps) => {
  const { t, i18n } = useTranslation(["auth", "common"]);
  const { data: session } = authClient.useSession();
  const userId = session?.user.id;

  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    ...auth.queries.accounts.getAll(userId),
    enabled: !!userId,
  });

  const accounts = data ?? [];
  const socials = accounts.filter((account) =>
    authConfig.providers.oAuth.includes(account.providerId),
  );
  const missing = connectable.filter(
    (provider) => !socials.some((social) => social.providerId === provider),
  );

  const connect = useMutation({
    ...auth.mutations.accounts.connect,
    onSuccess: async (_, { provider }) => {
      await queryClient.invalidateQueries(auth.queries.accounts.getAll(userId));
      toast.add({
        title: t("account.accounts.connect.success", {
          provider: PROVIDER_NAMES[provider as SocialProvider],
        }),
        type: "success",
      });
    },
  });

  const disconnect = useMutation({
    ...auth.mutations.accounts.disconnect,
    onSuccess: async (_, { accountId }) => {
      await queryClient.invalidateQueries(auth.queries.accounts.getAll(userId));
      const provider = accounts.find(
        (account) => account.id === accountId,
      )?.providerId;
      toast.add({
        title: t("account.accounts.disconnect.success", {
          provider: provider ? PROVIDER_NAMES[provider as SocialProvider] : "",
        }),
        type: "success",
      });
    },
  });

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("account.accounts.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("account.accounts.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent className="space-y-4">
        {isLoading && <Skeleton className="h-24" />}

        {socials.length > 0 && !isLoading && (
          <ul className="overflow-hidden rounded-md border">
            {socials.map((social) => {
              const provider = social.providerId as SocialProvider;
              const Icon = SocialIcons[provider];

              return (
                <li
                  key={social.id}
                  className="flex items-center gap-3 border-b px-4 py-3 last:border-b-0"
                >
                  <Icon className="size-8" />

                  <div className="me-auto flex flex-col">
                    <span className="text-sm font-medium" translate="no">
                      {PROVIDER_NAMES[provider]}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {t("account.accounts.connectedAt", {
                        date: social.updatedAt.toLocaleDateString(
                          i18n.language,
                        ),
                      })}
                    </span>
                  </div>

                  <ConfirmModal
                    provider={provider}
                    onConfirm={() =>
                      disconnect.mutate({ accountId: social.id })
                    }
                    render={
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={accounts.length === 1 || disconnect.isPending}
                      >
                        <span className="sr-only">
                          {t("account.accounts.disconnect.cta", {
                            provider: PROVIDER_NAMES[provider],
                          })}
                        </span>
                        {disconnect.isPending &&
                        disconnect.variables.accountId === social.id ? (
                          <Spinner className="size-4" />
                        ) : (
                          <Icons.Trash className="size-4" />
                        )}
                      </Button>
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}

        {missing.length > 0 && !isLoading && (
          <div className="flex flex-col items-start gap-3 rounded-md border border-dashed px-4 py-3">
            <div className="flex items-center justify-center gap-1">
              <Icons.Plus className="size-4" />
              <span className="text-sm font-medium">{t("addNew")}</span>
            </div>

            <hr className="bg-border w-full" />
            <div className="flex flex-wrap gap-2">
              {missing.map((provider) => {
                const Icon = SocialIcons[provider];

                return (
                  <Button
                    variant="outline"
                    className="gap-2 px-3"
                    key={provider}
                    disabled={connect.isPending}
                    onClick={() =>
                      connect.mutate({
                        provider,
                        callbackURL:
                          pathsConfig.dashboard.user.settings.security,
                        errorCallbackURL: pathsConfig.auth.error,
                      })
                    }
                  >
                    {connect.isPending &&
                    connect.variables.provider === provider ? (
                      <Spinner className="size-6" />
                    ) : (
                      <Icon className="size-6" />
                    )}
                    <span translate="no">{PROVIDER_NAMES[provider]}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        )}
      </SettingsCardContent>

      <SettingsCardFooter>
        <span>{t("account.accounts.info")}</span>
      </SettingsCardFooter>
    </SettingsCard>
  );
};

const ConfirmModal = ({
  provider,
  render,
  onConfirm,
}: {
  provider: SocialProvider;
  render: React.ReactElement;
  onConfirm: () => void;
}) => {
  const { t } = useTranslation(["common", "auth"]);

  return (
    <Modal>
      <ModalTrigger render={render} />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>
            {t("account.accounts.disconnect.cta", {
              provider: PROVIDER_NAMES[provider],
            })}
          </ModalTitle>
          <ModalDescription className="whitespace-pre-line">
            {t("account.accounts.disconnect.disclaimer", {
              provider: PROVIDER_NAMES[provider],
            })}
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <ModalClose
            render={<Button variant="outline">{t("cancel")}</Button>}
          />
          <ModalClose
            render={<Button onClick={onConfirm}>{t("continue")}</Button>}
          />
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
