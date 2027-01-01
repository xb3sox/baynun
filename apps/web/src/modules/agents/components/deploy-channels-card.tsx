"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import {
  ModeBadge,
  StatusBadge,
} from "~/modules/channels/components/connection-badges";
import { channels } from "~/modules/channels/lib/api";
import {
  canManageChannels,
  connectionsForAgent,
} from "~/modules/channels/lib/state";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { TurboLink as Link } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

/**
 * The WhatsApp numbers this agent answers. They are connected and moved in
 * the workspace's settings, never here.
 */
export function DeployChannelsCard({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization, activeMember } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  );
  const canManage = canManageChannels(activeMember?.role);
  const query = useQuery({
    ...channels.queries.connections(orgId),
    enabled: !!orgId && canManage,
  });

  if (activeMember && !canManage) {
    return (
      <p className="text-muted-foreground">
        {t("channels.whatsapp.restrictedBody")}
      </p>
    );
  }
  if (query.isPending) return <Skeleton className="h-11 w-full" />;
  if (query.isError) {
    return (
      <LoadErrorRow
        title={t("channels.whatsapp.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={() => query.refetch()}
      />
    );
  }
  const routed = connectionsForAgent(query.data.connections, agentId);

  return (
    <>
      {routed.length === 0 ? (
        <p className="text-muted-foreground">{t("channels.agentTab.none")}</p>
      ) : (
        <>
          <ul className="divide-border flex flex-col divide-y border-y">
            {routed.map((connection) => {
              const name =
                connection.displayPhoneNumber ?? connection.phoneNumberId;
              return (
                <li
                  key={connection.id}
                  className="flex min-h-11 min-w-0 flex-wrap items-center gap-2 py-1"
                >
                  <bdi dir="ltr" className="font-medium">
                    {name}
                  </bdi>
                  <ModeBadge sandbox={connection.sandbox} />
                  <StatusBadge status={connection.status} />
                  <Link
                    href={`${routes.channels}?connection=${encodeURIComponent(connection.id)}`}
                    className={buttonVariants({
                      variant: "ghost",
                      size: "sm",
                      className: "ms-auto -me-3",
                    })}
                    aria-label={t("channels.whatsapp.manageFor", { name })}
                  >
                    {t("channels.whatsapp.manage")}
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="text-muted-foreground">
            {t("agents.deploy.stepper.whatsappVerify")}
          </p>
        </>
      )}
      <Link
        href={`${routes.channels}#channel-whatsapp`}
        className={buttonVariants({ variant: "outline", className: "w-fit" })}
      >
        {t("agents.deploy.channels.manage")}
      </Link>
    </>
  );
}
