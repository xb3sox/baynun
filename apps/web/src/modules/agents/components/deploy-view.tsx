"use client";

import { useQuery } from "@tanstack/react-query";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { useState, useSyncExternalStore } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { UnsavedChanges } from "~/modules/common/forms/unsaved";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { AppearanceCard } from "../appearance/appearance-card";
import { agents } from "../lib/api";
import {
  buildEmbedSnippet,
  buildHostedChatUrl,
  DEPLOY_TABS,
  deployChannelFromHash,
} from "../lib/deploy";
import { DeployAccess } from "./deploy-access";
import { DeployInstall } from "./deploy-install";
import { DeploySkeleton } from "./deploy-skeleton";

import type { AgentDetail } from "../lib/api";
import type { DeployTab } from "../lib/deploy";

const subscribeNothing = () => () => undefined;
const readOrigin = () => window.location.origin;
const serverOrigin = () => "";

/**
 * Where the agent goes live: putting it on a site or a link, how it looks
 * there, and who can write to it.
 */
export function DeployView({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const origin = useSyncExternalStore(
    subscribeNothing,
    readOrigin,
    serverOrigin,
  );
  const agentQuery = useQuery(agents.queries.detail(orgId, agentId));
  const permission = usePermission({ agent: ["update"] });

  if (agentQuery.isError) {
    return (
      <LoadErrorRow
        title={t("agents.deploy.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={() => agentQuery.refetch()}
      />
    );
  }
  // Wait for the role too: fields must not flash read-only for owners.
  if (agentQuery.isPending || !origin || permission.isLoading) {
    return <DeploySkeleton />;
  }
  return (
    <DeployTabs
      key={agentId}
      orgId={orgId}
      agent={agentQuery.data.agent}
      origin={origin}
      canEdit={permission.allowed}
    />
  );
}

/** Rendered in the browser only, so the address is safe to read at once. */
function DeployTabs({
  orgId,
  agent,
  origin,
  canEdit,
}: {
  orgId: string;
  agent: AgentDetail["agent"];
  origin: string;
  canEdit: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const { activeOrganization, activeMember } = useActiveOrganization();
  const orgSlug = activeOrganization?.slug ?? "";
  // The identity secret API is admins and owners only (#514).
  const isAdmin =
    activeMember?.role === "owner" || activeMember?.role === "admin";
  const [saved, setSaved] = useQueryState(
    "tab",
    parseAsStringLiteral(DEPLOY_TABS).withDefault("install"),
  );
  // A link to `#channels` means Install, whatever tab the address names.
  const [isLinked, setIsLinked] = useState(
    () => deployChannelFromHash(window.location.hash) !== "website",
  );
  const tab = isLinked ? "install" : saved;
  const openTab = (next: DeployTab) => {
    setIsLinked(false);
    void setSaved(next);
  };

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => {
        const match = DEPLOY_TABS.find((id) => id === next);
        if (match) openTab(match);
      }}
      className={cn(
        "w-full min-w-0 gap-6",
        // The save bar is as wide as what it saves.
        tab === "appearance" ? "max-w-260" : "max-w-180",
      )}
    >
      {/* The same plain row as the pages of the other groups in the header. */}
      <TabsList
        variant="line"
        className="gap-5 border-b-0 group-data-horizontal/tabs:h-6 max-md:-my-2 max-md:group-data-horizontal/tabs:h-11 [&>[data-slot=tab-indicator]]:hidden"
      >
        {DEPLOY_TABS.map((id) => (
          <TabsTrigger
            key={id}
            value={id}
            className="font-normal group-data-[variant=line]/tabs-list:h-full group-data-[variant=line]/tabs-list:px-0 group-data-[variant=line]/tabs-list:hover:bg-transparent data-active:font-medium"
          >
            {t(`agents.deploy.tabs.${id}`)}
          </TabsTrigger>
        ))}
      </TabsList>
      {/* One Save for all of them. The panels stay in the page, so what was
          typed in one is still there after a look at another. */}
      <UnsavedChanges>
        <TabsContent value="install" keepMounted>
          <DeployInstall
            orgId={orgId}
            agentId={agent.id}
            isPublished={agent.status === "active"}
            snippet={buildEmbedSnippet(origin, agent.id)}
            chatUrl={buildHostedChatUrl(
              origin,
              i18n.language,
              orgSlug,
              agent.slug,
            )}
            canEdit={canEdit}
            isAdmin={isAdmin}
          />
        </TabsContent>
        <TabsContent value="appearance" keepMounted>
          <AppearanceCard
            orgId={orgId}
            agentId={agent.id}
            agentName={agent.name}
            questions={agent.suggestedPrompts ?? []}
            canEdit={canEdit}
            isAdmin={isAdmin}
            onInvalid={() => openTab("appearance")}
          />
        </TabsContent>
        <TabsContent value="access" keepMounted>
          <DeployAccess
            orgId={orgId}
            agentId={agent.id}
            canEdit={canEdit}
            isAdmin={isAdmin}
            onInvalid={() => openTab("access")}
          />
        </TabsContent>
      </UnsavedChanges>
    </Tabs>
  );
}
