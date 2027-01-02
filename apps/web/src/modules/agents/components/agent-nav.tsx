"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { pathsConfig } from "~/config/paths";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { RowMenu } from "~/modules/common/records/row-menu";
import { TurboLink } from "~/modules/common/turbo-link";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { AgentNavSkeleton } from "./agent-nav-skeleton";
import { AgentTabs } from "./agent-nav-tabs";
import { AgentPausedNotice, PauseAgentDialog } from "./agent-pause";
import { AgentPublishDialog } from "./agent-publish-dialog";
import { AgentStatus } from "./agent-status";

import type { AgentTab } from "../lib/playground";
import type { Ref } from "react";

/** The button that opens the test chat beside the page. */
interface TestToggle {
  /** The chat is open over the page. */
  readonly isOpen: boolean;
  /**
   * The chat stands beside the page on wide screens. It has its own title and
   * close button there, so this button steps aside.
   */
  readonly isBeside: boolean;
  readonly onOpen: () => void;
}

/**
 * The agent's header: which agent, what customers get, what waits, and the
 * way to every page about it. Lives in the layout, once for all of them.
 */
export function AgentNav({
  agentId,
  tab,
  test,
  testButtonRef,
  phoneTestButtonRef,
}: {
  agentId: string;
  tab: AgentTab;
  /** Left out on pages that are a chat or run their own tests. */
  test?: TestToggle;
  testButtonRef?: Ref<HTMLButtonElement>;
  phoneTestButtonRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;
  const { detail, liveVersion, newestVersion, hasDraft, publishWaiting } =
    useAgentWorkspace();
  const publishPermission = usePermission({ agent: ["publish"] });
  const canPause = usePermission({ agent: ["update"] }).allowed;
  const [isReviewing, setIsReviewing] = useState(false);
  const [isPausing, setIsPausing] = useState(false);

  if (!detail) return <AgentNavSkeleton />;
  const name = detail.agent.name || t("agents.defaultName");

  /** One button in two places: in the header, or beside the page picker. */
  const testButton = (ref: Ref<HTMLButtonElement> | undefined, place: string) =>
    test && (
      <Button
        ref={ref}
        type="button"
        variant="outline"
        className={cn(place, test.isBeside && "xl:hidden")}
        aria-expanded={test.isOpen}
        onClick={test.onOpen}
      >
        <Icons.MessageCircle aria-hidden />
        {t("agents.review.testChat")}
      </Button>
    );

  return (
    <>
      <PageHeader
        className={cn(
          "relative w-full min-w-0",
          // On a phone the menu stands beside the name. Without a Publish
          // button there is no row of actions, and no gap for one.
          "max-sm:[&_h1]:pe-12 max-sm:[&>div:first-child]:gap-0",
        )}
        leading={<PersonAvatar name={name} size="lg" />}
        title={
          // Starts where the page starts, whatever language the name is in. The
          // padding is room for the tail of a last letter such as "ر" and for the
          // dots of a cut name, which the two-line limit would cut off.
          <span
            dir="auto"
            title={name}
            className="-ms-1 -me-3 line-clamp-2 max-w-160 ps-1 pe-3 [text-align:-webkit-match-parent] [text-align:match-parent] text-wrap"
          >
            {name}
          </span>
        }
        status={
          <>
            <AgentStatus status={detail.agent.status} />
            {liveVersion === null ? (
              <span>{t("agents.review.none")}</span>
            ) : (
              <TurboLink
                href={routes.releases(agentId)}
                title={t("agents.review.history")}
                className="hover:text-foreground focus-visible:outline-ring rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:-my-3 max-md:py-3"
              >
                {t("agents.review.version", { number: liveVersion })}
              </TurboLink>
            )}
            {hasDraft && (
              <StatusDot tone="warning" className="text-foreground">
                {t("agents.shell.unpublished")}
              </StatusDot>
            )}
            {newestVersion !== null &&
              newestVersion !== liveVersion &&
              !publishPermission.isLoading &&
              !publishPermission.allowed && (
                <span>{t("agents.review.owner")}</span>
              )}
          </>
        }
        actions={
          <>
            {testButton(testButtonRef, "max-md:hidden")}
            {publishWaiting && (
              <Button
                type="button"
                className="max-sm:mt-3 max-sm:flex-1"
                onClick={() => setIsReviewing(true)}
              >
                {t("agents.review.title")}
              </Button>
            )}
            {/* On a phone it stands beside the name, not in a row of its own. */}
            <div className="max-sm:absolute max-sm:end-0 max-sm:top-0">
              <RowMenu name={name}>
                <DropdownMenuItem
                  render={<TurboLink href={routes.releases(agentId)} />}
                >
                  <Icons.Clock aria-hidden />
                  {t("agents.review.history")}
                </DropdownMenuItem>
                {publishPermission.allowed && liveVersion !== null && (
                  <DropdownMenuItem onClick={() => setIsReviewing(true)}>
                    <Icons.Info aria-hidden />
                    {t("agents.shell.liveDetails")}
                  </DropdownMenuItem>
                )}
                {canPause && detail.agent.status === "active" && (
                  <DropdownMenuItem onClick={() => setIsPausing(true)}>
                    <Icons.Pause aria-hidden />
                    {t("agents.pause.action")}
                  </DropdownMenuItem>
                )}
              </RowMenu>
            </div>
            {isPausing && (
              <PauseAgentDialog
                agent={{ id: agentId, name }}
                onClose={() => setIsPausing(false)}
              />
            )}
            {publishPermission.allowed && (
              <AgentPublishDialog
                agentId={agentId}
                isOpen={isReviewing}
                onOpenChange={setIsReviewing}
              />
            )}
          </>
        }
      />
      {detail.agent.status === "paused" && (
        <AgentPausedNotice agent={{ id: agentId, name }} canTurnOn={canPause} />
      )}
      <AgentTabs
        agentId={agentId}
        tab={tab}
        testButton={testButton(phoneTestButtonRef, "md:hidden")}
      />
    </>
  );
}
