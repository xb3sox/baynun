"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { useTestDraft } from "../hooks/use-test-draft";
import { agents } from "../lib/api";
import { toApiError } from "../lib/api-error";
import { AGENT_TABS } from "../lib/playground";
import { AgentStatus } from "./agent-status";

import type { AgentDetail } from "../lib/api";
import type { AgentTab } from "../lib/playground";

export function AgentNav({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation("dashboard");
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const orgSlug = activeOrganization?.slug ?? "";

  const detailQuery = useQuery(agents.queries.detail(orgId, agentId));

  const canPublish = usePermission({ agent: ["publish"] }).allowed;
  const [review, setReview] = useState<AgentDetail | null>(null);
  const publishMutation = useMutation({
    mutationFn: async ({
      expectedVersionId,
      expectedReleaseId,
    }: {
      expectedVersionId: string;
      expectedReleaseId: string | null;
    }) => {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agentId}/releases`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            changelog: "Published from dashboard",
            expectedVersionId,
            expectedReleaseId,
          }),
        },
      );
      // A refusal (e.g. the simulated-customer gate, #511) is shown translated.
      if (!res.ok) throw await toApiError(res);
      return res.json();
    },
    onSuccess: async () => {
      setReview(null);
      toast.add({ title: t("agents.releasePublished"), type: "success" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
        queryClient.invalidateQueries({ queryKey: ["agents", orgId] }),
      ]);
    },
    onError: () => {
      void detailQuery.refetch();
    },
  });

  // Show the version this refetch finds, not the cached one the review
  // opens with. Publish stays disabled until it lands.
  const refreshReview = async () => {
    const { data } = await detailQuery.refetch();
    if (data) setReview((shown) => shown && data);
  };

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
  const selected =
    AGENT_TABS.find(
      (key) =>
        pathname.endsWith(tabs[key].href) ||
        (key !== "test" && pathname.includes(tabs[key].href + "/")),
    ) ?? "test";
  const groups: { label: string; main: AgentTab; sections: AgentTab[] }[] = [
    { label: tabs.test.label, main: "test", sections: ["test", "evals"] },
    { label: tabs.knowledge.label, main: "knowledge", sections: ["knowledge"] },
    {
      label: t("agents.review.configure"),
      main: "behaviour",
      sections: ["behaviour", "flows", "actions", "settings"],
    },
    {
      label: t("agents.review.publish"),
      main: "deploy",
      sections: ["deploy", "releases"],
    },
  ];
  const sections =
    groups.find((group) => group.sections.includes(selected))?.sections ?? [];
  const agent = detailQuery.data?.agent;
  const draft = review?.latestVersion;
  const current = review?.releases.find(
    (item) => item.id === review.agent.currentReleaseId,
  );
  const stale =
    !!review &&
    (draft?.id !== detailQuery.data?.latestVersion?.id ||
      review.agent.currentReleaseId !== agent?.currentReleaseId);
  const busy = publishMutation.isPending;
  const fieldNames: Record<string, string> = {
    systemPrompt: t("agents.review.instructions"),
    modelName: t("agents.review.model"),
    modelProvider: t("agents.review.model"),
    maxTokens: t("agents.review.length"),
    temperature: t("agents.review.temperature"),
    refusalPhrase: t("agents.review.fallback"),
    replyStyle: t("agents.review.style"),
    procedures: t("agents.review.procedures"),
    flows: t("agents.tabs.flows"),
  };
  const changes = [
    ...new Set(
      review?.changedFields?.map(
        (key) => fieldNames[key] ?? t("agents.review.configure"),
      ),
    ),
  ];
  const published = detailQuery.data?.publishedVersionNumber;
  const newest = detailQuery.data?.latestVersion?.versionNumber;
  const [wantsDraft] = useTestDraft();
  const testing = wantsDraft ? newest : (published ?? newest);

  return (
    <PageHeader
      className="min-w-0"
      leading={
        <span className="bg-accent text-accent-foreground grid size-11 shrink-0 place-items-center rounded-lg">
          <Icons.Bot aria-hidden className="size-5" />
        </span>
      }
      title={tabs[selected].label}
      description={
        <bdi dir="auto" className="break-all">
          {agent?.name ?? t("agents.defaultName")}
        </bdi>
      }
      status={agent && <AgentStatus status={agent.status} />}
      actions={
        canPublish && (
          <Dialog
            open={!!review}
            onOpenChange={(open) => {
              if (busy) return;
              publishMutation.reset();
              setReview(open ? (detailQuery.data ?? null) : null);
              if (open) void refreshReview();
            }}
          >
            <DialogTrigger
              render={
                <Button
                  variant="outline"
                  disabled={!detailQuery.data?.latestVersion}
                />
              }
            >
              {t("agents.review.title")}
            </DialogTrigger>
            <DialogContent
              showCloseButton={false}
              className="max-h-[90dvh] overflow-y-auto wrap-anywhere"
            >
              <DialogHeader>
                <DialogTitle>
                  {t("agents.review.title")} · <bdi>{review?.agent.name}</bdi>
                </DialogTitle>
                <DialogDescription>
                  {t("agents.review.warning")}
                </DialogDescription>
              </DialogHeader>
              <dl className="bg-muted grid gap-3 rounded-xl p-4 text-sm">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt>{t("agents.review.live")}</dt>
                  <dd>
                    {review?.publishedVersionNumber && (
                      <>
                        {t("agents.review.version", {
                          number: review.publishedVersionNumber,
                        })}{" "}
                        ·{" "}
                      </>
                    )}
                    {current
                      ? new Intl.DateTimeFormat(i18n.language, {
                          dateStyle: "medium",
                          numberingSystem: "latn",
                          calendar: "gregory",
                        }).format(new Date(current.publishedAt))
                      : t("agents.review.none")}
                  </dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2 font-semibold">
                  <dt>{t("agents.review.draft")}</dt>
                  <dd>
                    {draft &&
                      t("agents.review.version", {
                        number: draft.versionNumber,
                      })}
                  </dd>
                </div>
              </dl>
              {current && (
                <p className="text-sm">
                  {changes.length
                    ? t("agents.review.changes", {
                        fields: new Intl.ListFormat(i18n.language).format(
                          changes,
                        ),
                      })
                    : t("agents.review.same")}
                </p>
              )}
              {draft && (
                <details>
                  <summary className="cursor-pointer py-2">
                    {t("agents.review.instructions")}
                  </summary>
                  <p
                    dir="auto"
                    className="text-sm wrap-anywhere whitespace-pre-wrap"
                  >
                    {draft.systemPrompt}
                  </p>
                </details>
              )}
              {(stale || publishMutation.isError || detailQuery.isError) && (
                <p role="alert" className="text-destructive text-sm">
                  {stale
                    ? t("agents.review.changed")
                    : errorText(publishMutation.error ?? detailQuery.error)}
                </p>
              )}
              <DialogFooter>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setReview(null)}
                >
                  {t("agents.review.cancel")}
                </Button>
                <Button
                  disabled={
                    !draft ||
                    busy ||
                    stale ||
                    detailQuery.isFetching ||
                    detailQuery.isError
                  }
                  onClick={() => {
                    if (draft && review)
                      publishMutation.mutate({
                        expectedVersionId: draft.id,
                        expectedReleaseId: review.agent.currentReleaseId,
                      });
                  }}
                >
                  {busy ? t("agents.publishing") : t("agents.publish")}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )
      }
    >
      <nav aria-label={t("agents.navLabel")} className="grid min-w-0 gap-2">
        <div className="bg-muted flex grid-cols-4 flex-wrap gap-0.5 rounded-lg p-0.5 min-[390px]:grid sm:w-fit">
          {groups.map(({ label, main, sections: children }) => (
            <Link
              key={main}
              href={tabs[main].href}
              aria-current={
                children.includes(selected) ? "location" : undefined
              }
              className="text-muted-foreground hover:text-foreground aria-[current]:text-foreground aria-[current]:bg-card flex min-h-8 flex-auto items-center justify-center rounded-md px-4 text-center text-sm font-medium wrap-anywhere aria-[current]:shadow-sm max-md:min-h-11 max-md:px-1"
            >
              {label}
            </Link>
          ))}
        </div>
        {sections.length > 1 && (
          <div className="flex flex-wrap gap-x-3 border-b">
            {sections.map((key) => (
              <Link
                key={key}
                href={tabs[key].href}
                aria-current={key === selected ? "page" : undefined}
                className={cn(
                  "flex min-h-10 items-center border-b-2 px-1 text-sm max-md:min-h-11",
                  key === selected
                    ? "text-foreground border-primary font-medium"
                    : "text-muted-foreground hover:text-foreground border-transparent",
                )}
              >
                {key === "test" ? t("agents.review.testChat") : tabs[key].label}
              </Link>
            ))}
          </div>
        )}
        {selected === "test" && (
          <p className="text-muted-foreground text-sm">
            {testing && (
              <strong>
                {published === testing
                  ? t("agents.review.testingLive", { number: testing })
                  : t("agents.review.testingDraft", { number: testing })}{" "}
                ·{" "}
              </strong>
            )}
            {t("agents.review.preview")}
          </p>
        )}
      </nav>
    </PageHeader>
  );
}
