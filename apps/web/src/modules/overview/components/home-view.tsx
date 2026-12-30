import { cookies } from "next/headers";

import { Flag, isFlagEnabled } from "@workspace/flags";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Card } from "@workspace/ui-web/card";
import { Count } from "@workspace/ui-web/count";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import { Progress } from "@workspace/ui-web/progress";

import { pathsConfig } from "~/config/paths";
import { getMemberByUserId, getSession } from "~/lib/auth/server";
import { getTranslation } from "~/lib/i18n";
import {
  canUseNav,
  toNavRole,
} from "~/modules/common/layout/dashboard/nav/config";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { TurboLink } from "~/modules/common/turbo-link";
import { ContactInitial } from "~/modules/inbox/components/contact-initial";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import { formatCount, OVERVIEW_PERIODS } from "../lib/format";
import { setupComplete, setupProgress, setupSteps } from "../lib/setup";
import { isSetupHidden, setupHiddenCookie } from "../lib/setup-visibility";
import {
  loadOverview,
  Metric,
  metricDelta,
  OverviewError,
  PeriodSwitch,
} from "./overview-parts";
import { OwnerAssistant } from "./owner-assistant";
import { SetupCard, SetupDone } from "./setup-card";
import { SetupVisibility } from "./setup-visibility";

import type { OverviewPeriod } from "../lib/format";
import type { Overview, T } from "./overview-parts";

type Paths = ReturnType<typeof pathsConfig.dashboard.organization>;

/**
 * The workspace Home (issue #291): what needs the team today. The "needs
 * you" list first, the setup checklist beside it until it is done (then one
 * line), and at most three numbers that Analytics does not repeat. Trends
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
    return (
      <OverviewError
        title={t("home.error.title")}
        description={t("home.error.description")}
        retry={t("home.error.retry")}
        href={`${paths.index}?period=${period}`}
      />
    );
  }

  // Beta (#849): no WhatsApp step until the connect flow is on.
  const isWhatsAppOn = isFlagEnabled(Flag.WHATSAPP_CONNECT);
  const steps = setupSteps(overview.setup).filter(
    (step) => isWhatsAppOn || step.id !== "whatsapp",
  );
  const progress = setupProgress(steps);
  const isSetupDone = setupComplete(steps);
  const hasAgent = overview.setup.agentCount > 0;
  // The assistant reads every conversation: owners and admins only (#512).
  const canAskAssistant = canUseNav("admin", toNavRole(member?.role));
  const setupCookie = setupHiddenCookie(
    session?.user.id ?? "anonymous",
    organizationId,
  );
  const setupHidden = isSetupHidden(cookieStore.get(setupCookie)?.value);
  const progressLabel = t("home.setup.progress", {
    done: formatCount(progress.done, locale),
    total: formatCount(progress.total, locale),
  });
  const setup = !isSetupDone && (
    <SetupVisibility
      defaultHidden={setupHidden}
      cookieName={setupCookie}
      title={t("home.setup.title")}
      progress={progressLabel}
      showLabel={t("home.setup.show")}
    >
      <SetupCard
        t={t}
        steps={steps}
        setup={overview.setup}
        paths={paths}
        locale={locale}
      />
    </SetupVisibility>
  );
  const metrics = (
    <Metrics t={t} overview={overview} locale={locale} period={period} />
  );
  return (
    <div className="flex w-full flex-col gap-5">
      <PageHeader
        title={t("home.heading")}
        description={t("home.description")}
        actions={
          hasAgent && (
            <PeriodSwitch
              label={t("home.periodLabel")}
              periods={OVERVIEW_PERIODS}
              period={period}
              href={(days) => `${paths.index}?period=${days}`}
              periodLabel={(days) => t(`home.period.${days}`)}
            />
          )
        }
      />

      {!hasAgent ? (
        <div className="max-w-3xl">{setup}</div>
      ) : (
        <>
          {metrics}
          <div
            className={cn(
              "grid items-start gap-4",
              !isSetupDone &&
                !setupHidden &&
                "xl:grid-cols-3 xl:[&>:first-child]:col-span-2",
            )}
          >
            <NeedsYou t={t} overview={overview} paths={paths} locale={locale} />
            <div className="min-w-0">
              {setup}
              {isSetupDone && (
                <SetupDone
                  label={t("home.setup.complete")}
                  action={{
                    href: paths.agents.index,
                    label: t("home.setup.completeAction"),
                  }}
                />
              )}
            </div>
          </div>
        </>
      )}
      {hasAgent && canAskAssistant && (
        <details className="bg-card rounded-xl border px-5 py-3 shadow-sm">
          <summary className="cursor-pointer py-2 font-medium">
            {t("home.assistant.title")}
          </summary>
          <OwnerAssistant organizationId={organizationId} slug={slug} />
        </details>
      )}
    </div>
  );
}

/**
 * At most three numbers, none repeated on Analytics (issue #291): leads and
 * appointment requests in the period, and this month's AI credits.
 * Conversations, handoffs and unanswered questions are Analytics' tiles.
 */
function Metrics({
  t,
  overview,
  locale,
  period,
}: {
  t: T;
  overview: Overview;
  locale: string;
  period: OverviewPeriod;
}) {
  const { totals, previousTotals, aiReplyQuota } = overview;
  const delta = (key: "leads" | "appointments") =>
    metricDelta(t, totals[key], previousTotals?.[key], period, locale);
  // "No data yet" only when there were no conversations in either period: a
  // busy workspace with zero leads shows 0, which is a real result.
  const noData =
    totals.conversations === 0 && !previousTotals?.conversations
      ? t("home.metrics.noData")
      : null;
  const quotaPercent =
    aiReplyQuota.limit > 0
      ? Math.min(
          100,
          Math.round((aiReplyQuota.used / aiReplyQuota.limit) * 100),
        )
      : 0;
  return (
    <section aria-labelledby="home-metrics" className="flex flex-col gap-3">
      <h2 id="home-metrics" className="sr-only">
        {t("home.metrics.title")}
      </h2>
      <dl
        data-testid="home-metrics"
        className="grid grid-cols-2 gap-4 sm:grid-cols-3"
      >
        <Metric
          label={t("home.metrics.leads")}
          value={formatCount(totals.leads, locale)}
          delta={delta("leads")}
          empty={noData}
        />
        <Metric
          label={t("home.metrics.appointments")}
          value={formatCount(totals.appointments, locale)}
          delta={delta("appointments")}
          empty={noData}
        />
        <Metric
          label={t("home.metrics.aiReplies")}
          hint={
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground -my-1.5"
                    aria-label={t("home.metrics.uxCredits")}
                  />
                }
              >
                <Icons.Info aria-hidden className="size-3.5" />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72 text-sm">
                {t("home.metrics.aiRepliesNote")}
              </PopoverContent>
            </Popover>
          }
          value={t("home.metrics.aiRepliesValue", {
            used: formatCount(aiReplyQuota.used, locale),
            limit: formatCount(aiReplyQuota.limit, locale),
          })}
          isVolatile
          className="col-span-2 sm:col-span-1"
        >
          <dd className="py-1">
            <Progress
              value={quotaPercent}
              aria-label={t("home.metrics.aiReplies")}
              className={
                quotaPercent >= 90
                  ? "[&_[data-slot=progress-indicator]]:bg-warning"
                  : undefined
              }
            />
          </dd>
        </Metric>
      </dl>
    </section>
  );
}

/** Groups whose rows are customers, so a row shows who it is. */
const PEOPLE = new Set([
  "waiting",
  "appointments",
  "appointmentRequests",
  "leads",
]);

interface NeedsYouItem {
  key: string;
  label: string;
  /** Secondary text after the label: the agent, the service. */
  meta?: string | null;
  /** A time shown before the label (appointments). */
  time?: { iso: string; text: string } | null;
  href: string;
}

interface NeedsYouGroup {
  id: string;
  title: string;
  icon: React.ReactNode;
  count: number;
  items: NeedsYouItem[];
  /** The page that lists all of them. */
  more?: { href: string; label: string };
}

/**
 * Everything waiting on a person today (issue #291), most urgent first:
 * handoffs, unanswered questions, today's appointments, new appointment
 * requests, new leads, then failed sends and sources. Each row opens the record it names.
 */
function NeedsYou({
  t,
  overview,
  paths,
  locale,
}: {
  t: T;
  overview: Overview;
  paths: Paths;
  locale: string;
}) {
  const {
    waiting,
    failedWhatsApp,
    failedSources,
    unanswered,
    newLeads,
    todayAppointments,
    appointmentRequests,
  } = overview.attention;
  const visitor = t("home.attention.visitor");
  const iconClass = "text-muted-foreground size-4";
  const warnClass = "text-warning size-4";
  const groups: NeedsYouGroup[] = [
    {
      id: "waiting",
      title: t("home.attention.waiting"),
      icon: <Icons.Headset aria-hidden className={warnClass} />,
      count: waiting.count,
      items: waiting.items.map((item) => ({
        key: item.id,
        label: item.contactName ?? item.title ?? visitor,
        meta: item.contactName ? item.title : null,
        time: {
          iso: item.lastMessageAt,
          text: formatRelativeTime(item.lastMessageAt, locale),
        },
        href: paths.inbox.conversation(item.id),
      })),
      more: { href: paths.inbox.index, label: t("home.attention.openInbox") },
    },
    {
      id: "unanswered",
      title: t("home.attention.unanswered"),
      icon: <Icons.MessageCircleQuestion aria-hidden className={iconClass} />,
      count: unanswered.count,
      items: unanswered.items.map((item) => ({
        key: item.id,
        label: item.question,
        meta: item.agentName,
        href: paths.agents.unanswered(item.agentId),
      })),
    },
    {
      id: "appointments",
      title: t("home.attention.todayAppointments"),
      icon: <Icons.Calendar aria-hidden className={iconClass} />,
      count: todayAppointments.count,
      items: todayAppointments.items.map((item) => ({
        key: item.id,
        label:
          item.contactName ?? item.service ?? t("home.attention.appointment"),
        meta: item.contactName ? item.service : null,
        // In the appointment's own zone, as on the Appointments page.
        time: {
          iso: item.startsAt,
          text: formatTime(item.startsAt, locale, item.timezone),
        },
        href: paths.inbox.conversation(item.conversationId),
      })),
      more: {
        href: paths.appointments,
        label: t("home.attention.openAppointments"),
      },
    },
    {
      id: "appointmentRequests",
      title: t("home.attention.appointmentRequests"),
      icon: <Icons.ClockFading aria-hidden className={iconClass} />,
      count: appointmentRequests.count,
      items: appointmentRequests.items.map((item) => ({
        key: item.id,
        label:
          item.contactName ?? item.service ?? t("home.attention.appointment"),
        // Without a read time, the customer's own words for it.
        meta: item.startsAt
          ? item.contactName && item.service
          : (item.requestedTimeText ?? (item.contactName && item.service)),
        time: item.startsAt && {
          iso: item.startsAt,
          text: formatTime(item.startsAt, locale, item.timezone, true),
        },
        href: paths.inbox.conversation(item.conversationId),
      })),
      more: {
        href: paths.appointments,
        label: t("home.attention.openAppointments"),
      },
    },
    {
      id: "leads",
      title: t("home.attention.newLeads"),
      icon: <Icons.UserRoundPlus aria-hidden className={iconClass} />,
      count: newLeads.count,
      items: newLeads.items.map((item) => ({
        key: item.id,
        label: item.name ?? item.phone ?? item.email ?? visitor,
        meta: item.name ? (item.phone ?? item.email) : null,
        href: item.conversationId
          ? paths.inbox.conversation(item.conversationId)
          : paths.leads,
      })),
      more: { href: paths.leads, label: t("home.attention.openLeads") },
    },
    {
      id: "failedWhatsApp",
      title: t("home.attention.failedWhatsApp"),
      icon: <Icons.TriangleAlert aria-hidden className={warnClass} />,
      count: failedWhatsApp.count,
      items: failedWhatsApp.items.map((item) => ({
        key: item.messageId,
        label: item.contactName ?? visitor,
        href: paths.inbox.conversation(item.conversationId),
      })),
    },
    {
      id: "failedSources",
      title: t("home.attention.failedSources"),
      icon: <Icons.TriangleAlert aria-hidden className={warnClass} />,
      count: failedSources.count,
      items: failedSources.items.map((item) => ({
        key: item.id,
        label: item.name,
        meta: item.agentName,
        href: paths.agents.knowledge(item.agentId),
      })),
    },
  ];
  const open = groups.filter((group) => group.count > 0);
  const total = open.reduce((sum, group) => sum + group.count, 0);

  return (
    <Card
      data-testid="home-needs-you"
      className="flex flex-col overflow-hidden"
    >
      <div className="flex items-center justify-between gap-2 px-5 py-4">
        <h2 className="font-heading text-base font-semibold">
          {t("home.attention.title")}
        </h2>
        {total > 0 && (
          <Count tone="secondary">{formatCount(total, locale)}</Count>
        )}
      </div>
      {open.length === 0 ? (
        <p
          data-testid="home-needs-you-empty"
          className="text-muted-foreground flex items-center gap-2 px-5 pb-5 text-sm"
        >
          <Icons.CircleCheck aria-hidden className="text-success size-4" />
          {t("home.attention.empty")}
        </p>
      ) : (
        <div className="flex flex-col">
          {open.map((group) => (
            <NeedsYouSection
              key={group.id}
              t={t}
              group={group}
              locale={locale}
            />
          ))}
        </div>
      )}
    </Card>
  );
}

function NeedsYouSection({
  t,
  group,
  locale,
}: {
  t: T;
  group: NeedsYouGroup;
  locale: string;
}) {
  const hidden = group.count - group.items.length;
  return (
    <section
      data-group={group.id}
      aria-labelledby={`needs-you-${group.id}`}
      className="flex min-w-0 flex-col border-t"
    >
      <div className="bg-muted/60 flex min-h-10 items-center gap-2 px-5">
        <h3
          id={`needs-you-${group.id}`}
          className="flex min-w-0 items-center gap-2 text-sm font-medium"
        >
          {group.icon}
          <span className="min-w-0 truncate">{group.title}</span>
          <span className="text-muted-foreground tabular-nums">
            {formatCount(group.count, locale)}
          </span>
        </h3>
        {group.more && (
          <TurboLink
            href={group.more.href}
            className="text-muted-foreground hover:text-foreground ms-auto flex min-h-9 flex-none items-center gap-1 text-xs font-medium max-md:min-h-11"
          >
            {group.more.label}
            <Icons.ChevronRight
              aria-hidden
              className="size-3.5 rtl:-scale-x-100"
            />
          </TurboLink>
        )}
      </div>
      <ul className="flex flex-col p-2">
        {group.items.map((item) => (
          <li key={item.key}>
            <TurboLink
              href={item.href}
              className="hover:bg-muted focus-visible:outline-ring flex min-h-11 min-w-0 items-center gap-3 rounded-lg px-3 py-1.5 text-sm transition-colors duration-(--duration-micro) outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
            >
              {PEOPLE.has(group.id) ? (
                <ContactInitial name={item.label} className="size-7" />
              ) : null}
              {/* On the clipped box itself: a Latin name on an Arabic page
                  clips at its own end, not its start. */}
              <bdi dir="auto" className="min-w-0 truncate font-medium">
                {item.label}
              </bdi>
              {item.meta && (
                <span className="text-muted-foreground max-w-[40%] flex-none truncate text-sm">
                  <bdi dir="auto">{item.meta}</bdi>
                </span>
              )}
              {item.time && (
                <time
                  dateTime={item.time.iso}
                  className="text-muted-foreground ms-auto flex-none tabular-nums"
                >
                  {item.time.text}
                </time>
              )}
            </TurboLink>
          </li>
        ))}
        {hidden > 0 && (
          <li className="text-muted-foreground px-3 py-1.5 text-xs">
            {t("home.attention.more", { n: formatCount(hidden, locale) })}
          </li>
        )}
      </ul>
    </section>
  );
}

/** A time of day in the given IANA zone, with its day when asked. */
function formatTime(
  value: string,
  locale: string,
  timeZone: string,
  withDay = false,
) {
  return new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    ...(withDay && { day: "numeric", month: "short" }),
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(new Date(value));
}
