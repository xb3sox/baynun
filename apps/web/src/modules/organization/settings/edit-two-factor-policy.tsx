"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Icons } from "@workspace/ui-web/icons";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { authClient } from "~/lib/auth/client";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink } from "~/modules/common/turbo-link";
import { organization } from "~/modules/organization/lib/api";

import { usePermission } from "../hooks/use-permission";
import { useTwoFactorBlock } from "./use-two-factor-block";

const SWITCH_ID = "organization-require-two-factor";
const HINT_ID = `${SWITCH_ID}-hint`;

/** Workspace "require 2FA for owners and admins" policy (issue #151). */
export const EditTwoFactorPolicy = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation(["common", "organization"]);
  const permission = usePermission({ organization: ["update"] });
  const isBlocked = useTwoFactorBlock(organizationId);
  const { data: session } = authClient.useSession();
  const queryClient = useQueryClient();
  const query = organization.queries.twoFactorPolicy(organizationId);
  const { data, isError, refetch } = useQuery(query);

  const update = useMutation({
    ...organization.mutations.updateTwoFactorPolicy,
    onSuccess: async ({ requireTwoFactor }) => {
      await queryClient.invalidateQueries({ queryKey: query.queryKey });
      toast.add({
        title: t(
          requireTwoFactor
            ? "twoFactorPolicy.edit.enabled"
            : "twoFactorPolicy.edit.disabled",
        ),
        type: "success",
      });
    },
    onError: () => {
      toast.add({ title: t("common:error.general"), type: "error" });
    },
  });

  const isDenied = !permission.isLoading && !permission.allowed;
  // Turning it on needs your own 2FA first (the server refuses otherwise).
  const needsOwnTwoFactor =
    permission.allowed &&
    !!session &&
    !session.user.twoFactorEnabled &&
    !data?.requireTwoFactor;

  const hint = isDenied ? (
    t("twoFactorPolicy.edit.missingPermission")
  ) : needsOwnTwoFactor ? (
    <>
      {t("twoFactorPolicy.edit.enableYourselfFirst")} <EnableTwoFactorLink />
    </>
  ) : (
    t("twoFactorPolicy.edit.info")
  );

  return (
    <SettingsCard disabled={isDenied}>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("twoFactorPolicy.edit.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("twoFactorPolicy.edit.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>
      <SettingsCardContent className="-my-3">
        {data ? (
          <SettingRow
            label={t("twoFactorPolicy.edit.label")}
            htmlFor={SWITCH_ID}
            descriptionId={HINT_ID}
            description={
              permission.isLoading ? (
                <span className="bg-muted inline-block h-4 w-48 animate-pulse rounded-md align-middle" />
              ) : (
                hint
              )
            }
          >
            <Switch
              id={SWITCH_ID}
              aria-label={t("twoFactorPolicy.edit.label")}
              aria-describedby={HINT_ID}
              checked={data.requireTwoFactor}
              disabled={
                !permission.allowed ||
                isBlocked ||
                needsOwnTwoFactor ||
                update.isPending
              }
              onCheckedChange={(checked) =>
                update.mutate({
                  id: organizationId,
                  requireTwoFactor: checked,
                })
              }
            />
          </SettingRow>
        ) : isError ? (
          <LoadErrorRow
            title={t("settings.loadError")}
            retryLabel={t("common:tryAgain")}
            onRetry={() => void refetch()}
          />
        ) : (
          <Skeleton className="h-9 w-full" />
        )}
      </SettingsCardContent>
    </SettingsCard>
  );
};

/**
 * First on the page for an owner or admin the policy locks out: until their
 * own two-factor is on, the server refuses everything below.
 */
export const TwoFactorBlockNotice = ({
  organizationId,
}: {
  organizationId: string;
}) => {
  const { t } = useTranslation("organization");
  if (!useTwoFactorBlock(organizationId)) return null;
  return (
    <Alert variant="destructive">
      <Icons.AlertTriangle aria-hidden />
      <AlertDescription>
        <p>
          {t("twoFactorPolicy.edit.blocked")} <EnableTwoFactorLink />
        </p>
      </AlertDescription>
    </Alert>
  );
};

function EnableTwoFactorLink() {
  const { t } = useTranslation("organization");
  return (
    <TurboLink
      href={pathsConfig.dashboard.user.settings.security}
      className="text-primary font-medium underline underline-offset-4"
    >
      {t("twoFactorPolicy.edit.enableLink")}
    </TurboLink>
  );
}
