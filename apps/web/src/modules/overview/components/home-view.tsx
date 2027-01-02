import { cookies } from "next/headers";

import { Flag, isFlagEnabled } from "@workspace/flags";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getMemberByUserId, getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { TurboLink } from "~/modules/common/turbo-link";

import { formatCount } from "../lib/format";
import { isSetupNews, needsYouGroups, totalOf } from "../lib/needs-you";
import { setupComplete, setupProgress, setupSteps } from "../lib/setup";
import { isSetupHidden, setupHiddenCookie } from "../lib/setup-visibility";
import { AgentsPaused } from "./agents-paused";
import { AskSheet } from "./ask-sheet";
import { CreditsAlert } from "./credits-alert";
import { HomeNumbers, HomePeriod } from "./home-numbers";
import { NeedsYou } from "./needs-you";
import { loadOverview } from "./overview-parts";
import { RepliesPaused } from "./replies-paused";
import { SetupCard, SetupDone } from "./setup-card";
import { SetupVisibility } from "./setup-visibility";

import type { OverviewPeriod } from "../lib/format";
import type { T } from "./overview-parts";

/**
 * The workspace Home (#291), read from the top in a few seconds: how it is
 * going (three numbers), who needs a person, and what to set up next. Trends
 * live on Analytics.
 */
export async function HomeView({
  slug,
  organizationId,
  period,
}: {
  slug: string;
  organizationId: string;
  period: OverviewPeriod;
}) {
  const [{ t, i18n }, overview, session, cookieStore, member] =
    await Promise.all([
      getTranslation({ ns: "dashboard" }),
      loadOverview(organizationId, period),
      getSession(),
      cookies(),
      getSession().then((current) =>
        current
          ? getMemberByUserId({ organizationId, userId: current.user.id })
          : null,
      ),
    ]);
  const locale = i18n.language;
  const paths = pathsConfig.dashboard.organization(slug);

  if (!overview) {
    return <HomeError t={t} href={`${paths.index}?period=${period}`} />;
  }

  // Beta (#849): no WhatsApp step until the connect flow is on.
  const isWhatsAppOn = isFlagEnabled(Flag.WHATSAPP_CONNECT);
  const steps = setupSteps(overview.setup).filter(
    (step) => isWhatsAppOn || step.id !== "whatsapp",
  );
  const progress = setupProgress(steps);
  const isSetupDone = setupComplete(steps);
  const role = toNavRole(member?.role);
  const isManager = canUseNav("admin", role);
  const groups = needsYouGroups({
    t,
    attention: overview.attention,
    agentCount: overview.agents.length,
    paths,
    locale,
  });
  const total = totalOf(groups);
  const isQuiet = total === 0;
  const isOutOfReplies = overview.aiReplyQuota.paused !== null;
  const hasPausedAgent = overview.pausedAgents.length > 0;

  const setupCookie = setupHiddenCookie(
    session?.user.id ?? "anonymous",
    organizationId,
  );
  // A member can do none of the steps: one line, and the steps on request.
  const setup = isSetupDone ? null : (
    <SetupVisibility
      defaultHidden={
        !isManager || isSetupHidden(cookieStore.get(setupCookie)?.value)
      }
      cookieName={setupCookie}
      title={isManager ? t("home.setup.title") : t("home.setupByOthers")}
      progress={t("home.setup.progress", {
        done: formatCount(progress.done, locale),
        total: formatCount(progress.total, locale),
      })}
      showLabel={t("home.setup.show")}
    >
      <SetupCard
        t={t}
        steps={steps}
        setup={overview.setup}
        paths={paths}
        locale={locale}
        isQuiet={isQuiet}
        role={role}
      />
    </SetupVisibility>
  );

  // Nothing is counted until customers can reach the agent: the steps that
  // get it there come first, and the zeros after them.
  const isLive = overview.setup.published;
  const numbers = (
    <HomeNumbers
      t={t}
      overview={overview}
      hrefs={{
        leads: paths.leads,
        appointments: paths.appointments,
        credits: paths.settings.billing,
      }}
      locale={locale}
      period={period}
    />
  );

  // Before the first agent there is nothing to count and nobody waits.
  if (overview.setup.agentCount === 0) {
    return (
      // Alone on the page, so in the middle of it.
      <div className="mx-auto flex w-full max-w-180 flex-col gap-6">
        <PageHeader title={t("home.heading")} />
        <div className="group/first flex w-full flex-col gap-4">
          {setup}
          <EmptyState
            icon={<Icons.MessagesSquare />}
            title={isManager ? t("home.setup.noAgent") : t("home.noAgentYet")}
            // Only where the steps are hidden: they say the same, and more.
            className="hidden group-has-data-[testid=home-setup-hidden]/first:flex"
          >
            {isManager ? (
              <Button
                nativeButton={false}
                render={<TurboLink href={paths.agents.new} />}
              >
                {t("home.setup.resume")}
              </Button>
            ) : null}
          </EmptyState>
        </div>
      </div>
    );
  }

  return (
    <div className="flex w-full flex-col gap-4 md:gap-6">
      <PageHeader
        title={t("home.heading")}
        description={
          isQuiet
            ? undefined
            : t("home.summary", {
                count: total,
                formatted: formatCount(total, locale),
              })
        }
        actions={
          <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto">
            <HomePeriod t={t} period={period} href={paths.index} />
            {/* It reads every conversation: owners and admins only (#512). */}
            {isManager ? (
              <AskSheet organizationId={organizationId} slug={slug} />
            ) : null}
          </div>
        }
      />
      <AgentsPaused
        t={t}
        locale={locale}
        paused={overview.pausedAgents}
        isOnlyAgent={overview.agents.length === 1}
        agentsHref={paths.agents.index}
      />
      {isOutOfReplies ? (
        <RepliesPaused
          t={t}
          locale={locale}
          quota={overview.aiReplyQuota}
          billingHref={paths.settings.billing}
        />
      ) : (
        <CreditsAlert
          t={t}
          quota={overview.aiReplyQuota}
          href={paths.settings.billing}
          locale={locale}
        />
      )}
      {isLive ? numbers : null}
      <div
        className={cn(
          // Side by side while the steps show; hidden, they are one line.
          "grid items-start gap-4 md:gap-6 xl:has-data-[testid=home-setup]:grid-cols-[minmax(0,1fr)_20rem]",
          // Nobody waits: the steps are the work now, so they get the room.
          isQuiet &&
            "xl:has-data-[testid=home-setup]:*:data-[testid=home-needs-you]:order-last",
        )}
      >
        {/* "Nothing needs you" is not true while an agent is paused. */}
        {(isOutOfReplies || hasPausedAgent) && isQuiet ? null : (
          <NeedsYou t={t} groups={groups} locale={locale} />
        )}
        {setup}
        {isSetupDone &&
        !hasPausedAgent &&
        isSetupNews(overview.setup.firstConversationAt) ? (
          <SetupDone
            label={t("home.setup.complete")}
            action={{
              href: paths.agents.index,
              label: t("home.setup.completeAction"),
            }}
          />
        ) : null}
      </div>
      {isLive ? null : numbers}
    </div>
  );
}

function HomeError({ t, href }: { t: T; href: string }) {
  return (
    <div className="flex w-full flex-col gap-6">
      <PageHeader title={t("home.heading")} />
      <EmptyState
        role="alert"
        icon={<Icons.TriangleAlert />}
        title={t("home.error.title")}
        description={t("home.error.description")}
      >
        <Button
          variant="outline"
          nativeButton={false}
          render={<TurboLink href={href} />}
        >
          <Icons.RotateCcw aria-hidden />
          {t("home.error.retry")}
        </Button>
      </EmptyState>
    </div>
  );
}
