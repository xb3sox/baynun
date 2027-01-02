import { formatPhone } from "~/modules/common/records/format";
import { formatRelativeTime } from "~/modules/inbox/lib/format";

import type { Overview, T } from "../components/overview-parts";
import type { pathsConfig } from "~/config/paths";

type Paths = ReturnType<typeof pathsConfig.dashboard.organization>;

export interface NeedsYouItem {
  key: string;
  label: string;
  /** What it is about, after the name: the service, the agent. */
  meta?: string | null;
  time?: { iso: string; text: string; isLate?: boolean } | null;
  href: string;
}

export interface NeedsYouGroup {
  id: string;
  title: string;
  count: number;
  items: NeedsYouItem[];
  /** How many of `count` the rows stand for, when rows were merged. */
  received?: number;
  /** Something broke, so it gets the one warning sign. */
  isFailure?: boolean;
  /** The rows are customers, so a row shows who it is. */
  isPeople?: boolean;
  /** The page that lists all of them. Without one, no "See all". */
  page?: string;
}

/** From here on a customer has waited too long, and the time says so. */
const LATE_MS = 24 * 60 * 60 * 1000;

/** Rows a phone shows of a group that has its own page. */
export const PHONE_ROWS = 3;

/**
 * Everything waiting on a person today (#291), the most urgent first: people
 * who wait for a reply, replies that never arrived, today's appointments,
 * requests and leads, then what the agent could not read or answer.
 */
export function needsYouGroups({
  t,
  attention,
  agentCount,
  paths,
  locale,
  now = Date.now(),
}: {
  t: T;
  attention: Overview["attention"];
  agentCount: number;
  paths: Paths;
  locale: string;
  now?: number;
}): NeedsYouGroup[] {
  const {
    waiting,
    failedWhatsApp,
    failedSources,
    unanswered,
    newLeads,
    todayAppointments,
    appointmentRequests,
  } = attention;
  const customer = t("home.attention.visitor");
  const appointment = t("home.attention.appointment");
  // Sources and unanswered questions are listed per agent: with several
  // agents there is no page that shows all of them.
  const isOneAgent = agentCount === 1;
  const firstQuestion = unanswered.items[0];
  const firstSource = failedSources.items[0];

  const groups: NeedsYouGroup[] = [
    {
      id: "waiting",
      title: t("home.attention.waiting"),
      count: waiting.count,
      isPeople: true,
      page: paths.inbox.index,
      // Whoever has waited longest comes first.
      items: waiting.items
        .toSorted(
          (a, b) => Date.parse(a.lastMessageAt) - Date.parse(b.lastMessageAt),
        )
        .map((item) => ({
          key: item.id,
          label: item.contactName ?? item.title ?? t("inbox.guest"),
          meta: item.contactName
            ? item.title
            : item.title
              ? null
              : item.lastCustomerMessage,
          time: {
            iso: item.lastMessageAt,
            text: formatRelativeTime(item.lastMessageAt, locale),
            isLate: now - Date.parse(item.lastMessageAt) > LATE_MS,
          },
          href: paths.inbox.conversation(item.id),
        })),
    },
    {
      id: "failedWhatsApp",
      title: t("home.attention.failedWhatsApp"),
      count: failedWhatsApp.count,
      isFailure: true,
      isPeople: true,
      received: failedWhatsApp.items.length,
      // One row per message comes in; one row per conversation goes out.
      items: failedWhatsApp.items
        .filter(
          (item, index, all) =>
            all.findIndex(
              (other) => other.conversationId === item.conversationId,
            ) === index,
        )
        .map((item) => ({
          key: item.conversationId,
          label: item.contactName ?? customer,
          href: paths.inbox.conversation(item.conversationId),
        })),
    },
    {
      id: "appointments",
      title: t("home.attention.todayAppointments"),
      count: todayAppointments.count,
      isPeople: true,
      page: paths.appointments,
      items: todayAppointments.items.map((item) => ({
        key: item.id,
        label: item.contactName ?? item.service ?? appointment,
        meta: item.contactName ? item.service : null,
        // In the appointment's own zone, as on the Appointments page.
        time: {
          iso: item.startsAt,
          text: formatTime(item.startsAt, locale, item.timezone),
        },
        href: paths.inbox.conversation(item.conversationId),
      })),
    },
    {
      id: "appointmentRequests",
      title: t("home.attention.appointmentRequests"),
      count: appointmentRequests.count,
      isPeople: true,
      page: paths.appointments,
      items: appointmentRequests.items.map((item) => ({
        key: item.id,
        label: item.contactName ?? item.service ?? appointment,
        // Without a read time, the customer's own words for it.
        meta: item.startsAt
          ? item.contactName && item.service
          : (item.requestedTimeText ?? (item.contactName && item.service)),
        time: item.startsAt
          ? {
              iso: item.startsAt,
              text: formatTime(item.startsAt, locale, item.timezone, true),
            }
          : null,
        href: paths.inbox.conversation(item.conversationId),
      })),
    },
    {
      id: "leads",
      title: t("home.attention.newLeads"),
      count: newLeads.count,
      isPeople: true,
      page: paths.leads,
      items: newLeads.items.map((item) => ({
        key: item.id,
        label: item.name ?? phoneOf(item) ?? item.email ?? customer,
        meta: item.name ? (phoneOf(item) ?? item.email) : null,
        time: {
          iso: item.createdAt,
          text: formatRelativeTime(item.createdAt, locale),
        },
        href: item.conversationId
          ? paths.inbox.conversation(item.conversationId)
          : paths.leads,
      })),
    },
    {
      id: "failedSources",
      title: t("home.attention.failedSources"),
      count: failedSources.count,
      isFailure: true,
      page:
        isOneAgent && firstSource
          ? paths.agents.knowledge(firstSource.agentId)
          : undefined,
      items: failedSources.items.map((item) => ({
        key: item.id,
        label: item.name,
        meta: isOneAgent ? null : item.agentName,
        href: paths.agents.knowledge(item.agentId),
      })),
    },
    {
      id: "unanswered",
      title: t("home.attention.unanswered"),
      count: unanswered.count,
      page:
        isOneAgent && firstQuestion
          ? paths.agents.unanswered(firstQuestion.agentId)
          : undefined,
      // Knowledge holds the list; with one agent the most asked is enough.
      items: unanswered.items
        .slice(0, isOneAgent ? 1 : undefined)
        .map((item) => ({
          key: item.id,
          label: item.question,
          meta: isOneAgent ? null : item.agentName,
          href: paths.agents.unanswered(item.agentId),
        })),
    },
  ];
  return groups.filter((group) => group.count > 0);
}

/** How a group says there is more than its rows. */
export function moreOf(group: NeedsYouGroup): {
  /** "See all" on every screen, only on phones (fewer rows), or not at all. */
  seeAll: "always" | "phone" | null;
  /** Items no row and no page shows: "and 4 more". */
  hidden: number;
} {
  const shown = group.items.length;
  if (group.page) {
    return {
      seeAll:
        group.count > shown ? "always" : shown > PHONE_ROWS ? "phone" : null,
      hidden: 0,
    };
  }
  return { seeAll: null, hidden: group.count - (group.received ?? shown) };
}

export const totalOf = (groups: readonly NeedsYouGroup[]) =>
  groups.reduce((sum, group) => sum + group.count, 0);

/**
 * When the month's AI credits need a word: from 90 %, and once they are used
 * up. Counted on the credits, not on the rounded percent.
 */
export function creditsAlert(
  { used, limit }: { used: number; limit: number },
  locale: string,
): { level: "high"; percent: string } | { level: "used" } | null {
  if (limit <= 0) return null;
  if (used >= limit) return { level: "used" };
  if (used / limit < 0.9) return null;
  // Rounded down: 99.6 % is not "100 % used" while some are left.
  const percent = new Intl.NumberFormat(locale, {
    numberingSystem: "latn",
    style: "percent",
  }).format(Math.floor((used / limit) * 100) / 100);
  return { level: "high", percent };
}

const SETUP_DONE_DAYS = 7;

/** "Setup complete" is news for a week after the first conversation. */
export function isSetupNews(
  firstConversationAt: string | null,
  now: number = Date.now(),
) {
  if (!firstConversationAt) return false;
  const age = now - new Date(firstConversationAt).getTime();
  return age < SETUP_DONE_DAYS * 24 * 60 * 60 * 1000;
}

const phoneOf = ({ phone }: { phone: string | null }) =>
  phone ? formatPhone(phone) : null;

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
