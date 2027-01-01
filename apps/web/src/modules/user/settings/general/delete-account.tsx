"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { canSubscriptionStillBill } from "@workspace/billing";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import {
  Modal,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import { billing } from "~/modules/billing/lib/api";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";
import {
  DangerZone,
  DangerZoneItem,
} from "~/modules/common/layout/dashboard/settings-card";
import { TurboLink } from "~/modules/common/turbo-link";
import { organization } from "~/modules/organization/lib/api";

import { user } from "../../lib/api";

import type { User } from "@workspace/auth";

interface DeleteAccountProps {
  readonly user: User;
}

export const DeleteAccount = ({ user }: DeleteAccountProps) => {
  const { t } = useTranslation(["auth", "common"]);

  const summary = useQuery(billing.queries.summary.get(user.id));
  const organizations = useQuery({
    ...organization.queries.getBlockingAccountDeletion(user.id),
    enabled: !!user.id,
  });

  const activeSubscriptions = useMemo(
    () =>
      summary.data?.flatMap((customer) =>
        customer.subscriptions.filter(canSubscriptionStillBill),
      ),
    [summary.data],
  );

  const canDelete = useMemo(
    () =>
      !summary.isLoading &&
      !activeSubscriptions?.length &&
      // Unknown blockers (still loading, or the lookup failed) keep it off.
      organizations.isSuccess &&
      !organizations.data.length,
    [
      summary.isLoading,
      activeSubscriptions,
      organizations.isSuccess,
      organizations.data,
    ],
  );

  const subscriptionCount = activeSubscriptions?.length ?? 0;
  const organizationCount = organizations.data?.length ?? 0;
  // Blockers read as quiet notes with a link to fix them (#292), not as a
  // disabled red button inside a pink box.
  const blockers = [
    subscriptionCount > 0 && {
      href: pathsConfig.dashboard.user.settings.billing,
      text: t("account.delete.blocker.subscriptions.description", {
        count: subscriptionCount,
      }),
      link: t("account.delete.blocker.subscriptions.title", {
        count: subscriptionCount,
      }),
    },
    organizationCount > 0 && {
      href: pathsConfig.dashboard.user.index,
      text: t("account.delete.blocker.organizations.description", {
        count: organizationCount,
      }),
      link: t("account.delete.blocker.organizations.title", {
        count: organizationCount,
      }),
    },
  ].filter((blocker) => !!blocker);

  return (
    <DangerZone title={t("common:dangerZone")}>
      <DangerZoneItem
        title={t("account.delete.title")}
        description={t("account.delete.description")}
        note={
          blockers.length ? (
            <ul className="flex flex-col gap-1">
              {blockers.map((blocker) => (
                <li key={blocker.href} className="flex items-start gap-2">
                  <Icons.AlertTriangle
                    aria-hidden
                    className="text-warning mt-0.5 size-4 shrink-0"
                  />
                  <span className="flex flex-col">
                    <TurboLink
                      href={blocker.href}
                      className="text-primary w-fit font-medium underline-offset-4 hover:underline"
                    >
                      {blocker.link}
                    </TurboLink>
                    {blocker.text}
                  </span>
                </li>
              ))}
            </ul>
          ) : null
        }
        action={
          blockers.length ? null : (
            <ConfirmModal
              email={user.email}
              isAnonymous={user.isAnonymous ?? false}
              render={
                <Button
                  size="sm"
                  variant="destructive-outline"
                  disabled={!canDelete}
                >
                  {t("account.delete.cta")}
                </Button>
              }
            />
          )
        }
      />
    </DangerZone>
  );
};

const ConfirmModal = ({
  render,
  email,
  isAnonymous,
}: {
  render: React.ReactElement;
  /** Where the confirmation link goes. */
  email: string;
  isAnonymous: boolean;
}) => {
  const session = authClient.useSession();
  const router = useLocaleRouter();
  const { t } = useTranslation(["common", "auth"]);

  const deleteAccount = useMutation({
    ...user.mutations.delete.user,
    onSuccess: () => {
      toast.add({
        title: t("account.delete.confirmation.success"),
        type: "success",
      });
    },
  });

  const deleteAnonymousAccount = useMutation({
    ...user.mutations.delete.anonymous,
    onSuccess: async () => {
      await session.refetch();
      router.replace(pathsConfig.index);
      toast.add({
        title: t("account.delete.anonymous.confirmation.success"),
        type: "success",
      });
    },
  });

  const renderCta = () =>
    isAnonymous ? (
      <Button
        onClick={() => deleteAnonymousAccount.mutate(undefined)}
        variant="destructive"
        disabled={deleteAnonymousAccount.isPending}
      >
        {deleteAnonymousAccount.isPending ? (
          <Spinner />
        ) : (
          t("account.delete.cta")
        )}
      </Button>
    ) : (
      <Button
        onClick={() =>
          deleteAccount.mutate({
            callbackURL: pathsConfig.index,
          })
        }
        variant="destructive"
        disabled={deleteAccount.isPending}
      >
        {deleteAccount.isPending ? (
          <Spinner />
        ) : (
          t("account.delete.confirmation.cta")
        )}
      </Button>
    );

  return (
    <Modal>
      <ModalTrigger render={render} />
      <ModalContent>
        <ModalHeader>
          <ModalTitle>{t("account.delete.title")}</ModalTitle>
          <ModalDescription className="text-balance whitespace-pre-line">
            {isAnonymous
              ? t("account.delete.anonymous.disclaimer")
              : t("account.delete.disclaimer")}
          </ModalDescription>
          {isAnonymous ? null : (
            <p className="text-muted-foreground pt-2 text-sm">
              {t("account.delete.link")}
              <bdi
                dir="ltr"
                className="text-foreground block font-medium wrap-anywhere"
              >
                {email}
              </bdi>
            </p>
          )}
        </ModalHeader>
        <ModalFooter>
          <ModalClose
            render={<Button variant="outline">{t("cancel")}</Button>}
          />
          {renderCta()}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
};
