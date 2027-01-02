"use client";

import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { UnsavedChanges } from "~/modules/common/forms/unsaved";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { AppearanceCard } from "../appearance/appearance-card";
import { useDeployTab } from "../hooks/use-deploy-tab";
import { agents } from "../lib/api";
import {
  buildEmbedSnippet,
  buildHostedChatUrl,
  deployChannelFromHash,
} from "../lib/deploy";
import { DeployAccess } from "./deploy-access";
import { DeployInstall } from "./deploy-install";
import { DeploySkeleton } from "./deploy-skeleton";

import type { AgentDetail } from "../lib/api";

const subscribeNothing = () => () => undefined;
const readOrigin = () => window.location.origin;
const serverOrigin = () => "";

/**
 * Where the agent goes live: putting it on a site or a link, how it looks
 * there, and who can write to it.
 */
export function DeployView({
  agentId,
  isMailboxOn = false,
}: {
  agentId: string;
  /** This deployment has Gmail and Outlook sign-in switched on. */
  isMailboxOn?: boolean;
}) {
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
      isMailboxOn={isMailboxOn}
    />
  );
}

/** Rendered in the browser only, so the address is safe to read at once. */
function DeployTabs({
  orgId,
  agent,
  origin,
  canEdit,
  isMailboxOn,
}: {
  orgId: string;
  agent: AgentDetail["agent"];
  origin: string;
  canEdit: boolean;
  isMailboxOn: boolean;
}) {
  const { i18n } = useTranslation("dashboard");
  const { activeOrganization, activeMember } = useActiveOrganization();
  const orgSlug = activeOrganization?.slug ?? "";
  // The identity secret API is admins and owners only (#514).
  const isAdmin =
    activeMember?.role === "owner" || activeMember?.role === "admin";
  const [tab, openTab] = useDeployTab();
  // A link to `#channels` means Install, whatever tab the address names.
  const isLinked = useRef(
    deployChannelFromHash(window.location.hash) !== "website",
  );
  useLayoutEffect(() => {
    if (!isLinked.current) return;
    isLinked.current = false;
    void openTab("install", { history: "replace" });
  }, [openTab]);

  return (
    <div
      className={cn(
        "flex w-full min-w-0 flex-col gap-6 text-sm",
        // The save bar is as wide as what it saves.
        tab === "appearance" ? "max-w-260" : "max-w-180",
      )}
    >
      {/* One Save for all of them. The three stay in the page, so what was
          typed in one is still there after a look at another. */}
      <UnsavedChanges>
        <div data-deploy-tab="install" hidden={tab !== "install"}>
          <DeployInstall
            orgId={orgId}
            agentId={agent.id}
            isPublished={agent.status === "active" || agent.status === "paused"}
            snippet={buildEmbedSnippet(origin, agent.id)}
            chatUrl={buildHostedChatUrl(
              origin,
              i18n.language,
              orgSlug,
              agent.slug,
            )}
            canEdit={canEdit}
            isAdmin={isAdmin}
            isMailboxOn={isMailboxOn}
          />
        </div>
        <div data-deploy-tab="appearance" hidden={tab !== "appearance"}>
          <AppearanceCard
            orgId={orgId}
            agentId={agent.id}
            agentName={agent.name}
            questions={agent.suggestedPrompts ?? []}
            canEdit={canEdit}
            isAdmin={isAdmin}
            onInvalid={() => void openTab("appearance")}
          />
        </div>
        <div data-deploy-tab="access" hidden={tab !== "access"}>
          <DeployAccess
            orgId={orgId}
            agentId={agent.id}
            canEdit={canEdit}
            isAdmin={isAdmin}
            onInvalid={() => void openTab("access")}
          />
        </div>
      </UnsavedChanges>
    </div>
  );
}
