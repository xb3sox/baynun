"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { tabsListVariants } from "@workspace/ui-web/tabs";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { agentDetailQuery } from "../lib/agent-detail";
import { toApiError } from "../lib/api-error";
import { AGENT_TABS } from "../lib/playground";
import { AgentStatus } from "./agent-status";

import type { AgentTab } from "../lib/playground";

export function AgentNav({ agentId }: { agentId: string }) {
  const { t } = useTranslation("dashboard");
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";

  const detailQuery = useQuery(agentDetailQuery(orgId, agentId));

  const publishMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agentId}/releases`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ changelog: "Published from dashboard" }),
        },
      );
      // A refusal (e.g. the simulated-customer gate, #511) is shown translated.
      if (!res.ok) throw await toApiError(res);
      return res.json();
    },
    onSuccess: async () => {
      toast.add({ title: t("agents.releasePublished"), type: "success" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
        queryClient.invalidateQueries({ queryKey: ["agents", orgId] }),
      ]);
    },
    onError: (error: Error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });

  const routes = pathsConfig.dashboard.organization(orgSlug).agents;
  const tabs: Record<AgentTab, { label: string; href: string }> = {
    test: { label: t("agents.tabs.test"), href: routes.detail(agentId) },
    knowledge: {
      label: t("agents.knowledge"),
      href: routes.knowledge(agentId),
    },
    behaviour: {
      label: t("agents.tabs.behaviour"),
      href: routes.behaviour(agentId),
    },
    flows: { label: t("agents.tabs.flows"), href: routes.flows(agentId) },
    actions: {
      label: t("agents.actions.nav"),
      href: routes.actions(agentId),
    },
    evals: { label: t("agents.tabs.evals"), href: routes.evals(agentId) },
    deploy: { label: t("agents.deploy.nav"), href: routes.deploy(agentId) },
    releases: {
      label: t("agents.tabs.releases"),
      href: routes.releases(agentId),
    },
    settings: {
      label: t("agents.tabs.settings"),
      href: routes.settings(agentId),
    },
  };
  const links = AGENT_TABS.map((tab) => tabs[tab]);
  // Sub-pages (e.g. knowledge/unanswered) keep their section selected.
  const selected =
    links.find((item) => pathname.endsWith(item.href)) ??
    links.find(
      (item, index) => index > 0 && pathname.includes(`${item.href}/`),
    ) ??
    links[0];
  const agent = detailQuery.data?.agent;

  return (
    <PageHeader
      className="min-w-0"
      leading={
        <span className="bg-accent text-accent-foreground grid size-11 shrink-0 place-items-center rounded-lg">
          <Icons.Brain aria-hidden className="size-5" />
        </span>
      }
      title={selected?.label}
      description={
        <bdi className="break-all">
          {agent?.name ?? t("agents.defaultName")}
        </bdi>
      }
      status={agent && <AgentStatus status={agent.status} />}
      actions={
        <Button
          disabled={!orgId || publishMutation.isPending}
          onClick={() => publishMutation.mutate()}
        >
          {publishMutation.isPending
            ? t("agents.publishing")
            : t("agents.publish")}
        </Button>
      }
    >
      {/* The inline end fades so a clipped tab reads as "scroll for more". */}
      <nav
        aria-label={t("agents.navLabel")}
        className="overflow-x-auto ltr:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] rtl:[mask-image:linear-gradient(to_left,black_calc(100%-2rem),transparent)]"
      >
        <div
          className={cn(
            tabsListVariants({ variant: "line" }),
            "min-w-full justify-start ps-1 pe-8 pt-1",
          )}
        >
          {links.map((item) => {
            const active = item === selected;
            return (
              <Button
                key={item.href}
                variant="link"
                nativeButton={false}
                render={
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                  />
                }
                className="text-muted-foreground hover:text-foreground aria-[current=page]:text-primary aria-[current=page]:border-primary min-h-10 rounded-none border-b-2 border-transparent px-3 py-0 hover:no-underline focus-visible:-outline-offset-3 active:scale-100"
              >
                {item.label}
              </Button>
            );
          })}
        </div>
      </nav>
    </PageHeader>
  );
}
