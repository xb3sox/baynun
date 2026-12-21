"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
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

/** Keep routing changes in workspace settings, including on mobile. */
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
  const all = query.data?.connections ?? [];
  const routed = connectionsForAgent(all, agentId);

  return (
    <div id="channels" className="flex min-w-0 scroll-mt-6 flex-col gap-3">
      <p className="text-muted-foreground text-sm">
        {t("agents.deploy.channels.description")}
      </p>
      {!activeMember ? (
        <Skeleton className="h-12 w-full" />
      ) : !canManage ? (
        <p className="text-muted-foreground text-sm">
          {t("channels.whatsapp.restrictedBody")}
        </p>
      ) : query.isPending ? (
        <Skeleton className="h-12 w-full" />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("channels.whatsapp.loadError")}
          retryLabel={t("agents.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <>
          {routed.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("channels.agentTab.none")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {routed.map((connection) => (
                <li
                  key={connection.id}
                  className="bg-muted/60 flex min-w-0 flex-wrap items-center gap-2 rounded-lg p-2 ps-3"
                >
                  <bdi dir="ltr" className="font-medium">
                    {connection.displayPhoneNumber ?? connection.phoneNumberId}
                  </bdi>
                  <ModeBadge sandbox={connection.sandbox} />
                  <StatusBadge status={connection.status} />
                  <Link
                    href={`${routes.channels}?connection=${encodeURIComponent(connection.id)}`}
                    className="text-primary ms-auto min-h-10 py-2 text-sm underline underline-offset-4"
                    aria-label={t("channels.whatsapp.manageFor", {
                      name:
                        connection.displayPhoneNumber ??
                        connection.phoneNumberId,
                    })}
                  >
                    {t("channels.whatsapp.manage")}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {canManage ? (
        <div>
          <Link
            href={`${routes.channels}#channel-whatsapp`}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            <Icons.Settings aria-hidden="true" />
            {t("agents.deploy.channels.manage")}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
