"use client";

import { useSearchParams } from "next/navigation";
import { parseAsStringLiteral, useQueryState } from "nuqs";

import { useTranslation } from "@workspace/i18n";
import { RecordList, RecordRow } from "@workspace/ui-web/record-list";
import { TabsContent } from "@workspace/ui-web/tabs";

import { SettingsHeading } from "~/modules/common/layout/dashboard/settings-heading";
import { Bone, HeaderSkeleton } from "~/modules/common/states/skeletons";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { LoadingStatus } from "~/modules/organization/members/loading-status";

import { TwoFactorBlockNotice } from "./edit-two-factor-policy";
import { ApiKeysPanel, ApiKeysSkeleton } from "./integrations/api-keys";
import {
  STORE_COLUMNS,
  STORES_UNDER_TABS,
  StoresPanel,
} from "./integrations/stores";
import {
  INTEGRATION_TABS,
  integrationTabOf,
  integrationTabs,
  namedTab,
} from "./integrations/tabs";
import { WebhooksPanel, WebhooksSkeleton } from "./integrations/webhooks";
import { SectionTabs, SectionTabsSkeleton, TextBone } from "./section-tabs";

import type { IntegrationTab } from "./integrations/tabs";
import type { MemberRole } from "@workspace/auth";

/** Each section has its own address, so a link or Back leads to it. */
const tabParser = parseAsStringLiteral(INTEGRATION_TABS).withOptions({
  history: "push",
});

/**
 * Settings → Integrations (issue #75): the stores, the workspace's API keys
 * and its webhooks. Owners manage them; admins read keys and webhooks.
 */
export function IntegrationsView({
  isZapierEnabled,
  role: serverRole,
  isBlocked = false,
}: {
  isZapierEnabled: boolean;
  /** The member's role as the server read it, for the first paint. */
  role?: MemberRole;
  /** The API refuses them until they turn on two-factor. */
  isBlocked?: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization, activeMember, isMemberLoading } =
    useActiveOrganization();
  const [picked, setPicked] = useQueryState("tab", tabParser);
  const params = useSearchParams();
  const named = picked ?? namedTab(new URLSearchParams(params));
  const role = isMemberLoading ? serverRole : activeMember?.role;

  // Until the role is known: neither a button nor a "no".
  if (!activeOrganization || (isMemberLoading && !role)) {
    return <IntegrationsLoading />;
  }

  const isOwner = role === "owner";
  const organizationId = activeOrganization.id;
  const tab = integrationTabOf(named, isOwner);
  const labels = tabLabels(t);

  return (
    <>
      <SettingsHeading
        title={t("integrations.title")}
        description={t(
          isOwner ? "integrations.description" : "integrations.ownerOnly",
        )}
      />
      {isBlocked ? (
        <TwoFactorBlockNotice organizationId={organizationId} />
      ) : (
        <SectionTabs
          tabs={integrationTabs(isOwner).map((id) => ({
            id,
            label: labels[id],
          }))}
          value={tab}
          onChange={(next) =>
            void setPicked(
              next === integrationTabOf(null, isOwner) ? null : next,
            )
          }
          label={t("integrations.title")}
        >
          <TabsContent value="keys">
            <ApiKeysPanel
              organizationId={organizationId}
              canManage={isOwner}
              isZapierEnabled={isZapierEnabled}
            />
          </TabsContent>
          <TabsContent value="webhooks">
            <WebhooksPanel
              organizationId={organizationId}
              canManage={isOwner}
            />
          </TabsContent>
          {isOwner ? (
            <TabsContent value="stores">
              <StoresPanel organizationId={organizationId} />
            </TabsContent>
          ) : null}
        </SectionTabs>
      )}
    </>
  );
}

function tabLabels(
  t: ReturnType<typeof useTranslation<"dashboard">>["t"],
): Record<IntegrationTab, string> {
  return {
    stores: t("integrations.tabs.stores"),
    keys: t("integrations.keys.title"),
    webhooks: t("integrations.webhooks.title"),
  };
}

/** The page while it loads, in the shape of the tab its address names. */
export function IntegrationsLoading() {
  const { t } = useTranslation("dashboard");
  const { activeMember, isMemberLoading } = useActiveOrganization();
  // Until the role is known, most who open this page own the workspace.
  const isOwner = isMemberLoading || activeMember?.role === "owner";
  const tab = integrationTabOf(
    namedTab(new URLSearchParams(useSearchParams())),
    isOwner,
  );
  const labels = tabLabels(t);
  return (
    <LoadingStatus>
      <div className="mb-2">
        <HeaderSkeleton />
      </div>
      <SectionTabsSkeleton
        labels={integrationTabs(isOwner).map((id) => labels[id])}
      />
      {tab === "stores" ? <StoresSkeleton /> : null}
      {tab === "keys" ? <ApiKeysSkeleton canManage={isOwner} /> : null}
      {tab === "webhooks" ? <WebhooksSkeleton canManage={isOwner} /> : null}
    </LoadingStatus>
  );
}

function StoresSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div aria-hidden className="text-sm">
      <RecordList columns={STORE_COLUMNS} className={STORES_UNDER_TABS}>
        {(["salla", "zid"] as const).map((store) => (
          <RecordRow
            key={store}
            className="max-md:grid-cols-1 max-md:gap-y-3 max-md:py-4 md:py-3"
          >
            <div className="flex min-w-0 flex-col items-start">
              <TextBone>{t(`integrations.${store}.title`)}</TextBone>
              <TextBone>{t(`integrations.${store}.description`)}</TextBone>
            </div>
            <Bone className="h-9 w-28 rounded-md max-md:h-11" />
          </RecordRow>
        ))}
      </RecordList>
    </div>
  );
}
