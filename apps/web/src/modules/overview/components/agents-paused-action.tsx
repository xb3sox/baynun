"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useTranslation } from "@workspace/i18n";

import { TurnOnAgentButton } from "~/modules/agents/components/agent-pause";
import { agents } from "~/modules/agents/lib/api";
import { TurboLink } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

interface PausedAgent {
  readonly id: string;
  readonly name: string;
}

/** For those who may change an agent: one is turned on here, several in their list. */
export function AgentsPausedAction({
  agent,
  agentsHref,
}: {
  agent: PausedAgent | null;
  agentsHref: string;
}) {
  const { t } = useTranslation("dashboard");
  if (!usePermission({ agent: ["update"] }).allowed) return null;
  return agent ? (
    <TurnOn agent={agent} />
  ) : (
    <TurboLink
      href={agentsHref}
      className="focus-visible:outline-ring flex min-h-9 items-center rounded-md font-medium underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:min-h-11"
    >
      {t("home.setup.completeAction")}
    </TurboLink>
  );
}

function TurnOn({ agent }: { agent: PausedAgent }) {
  const router = useRouter();
  const orgId = useActiveOrganization().activeOrganization?.id ?? "";
  // The button reads this list again; Home itself comes from the server.
  const { data } = useQuery({
    ...agents.queries.list(orgId),
    enabled: !!orgId,
  });
  const isOn = data?.agents.some(
    (row) => row.id === agent.id && row.status === "active",
  );
  useEffect(() => {
    if (isOn) router.refresh();
  }, [isOn, router]);

  return <TurnOnAgentButton agent={agent} className="max-md:min-h-11" />;
}
