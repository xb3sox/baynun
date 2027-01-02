import { describe, expect, it } from "vitest";

import { pathsConfig } from "~/config/paths";

import {
  creditsAlert,
  isSetupNews,
  moreOf,
  needsYouGroups,
  totalOf,
} from "./needs-you";

import type { Overview, T } from "../components/overview-parts";

type Attention = Overview["attention"];

const t = ((key: string) => key) as unknown as T;
const paths = pathsConfig.dashboard.organization("acme");
const NOW = "2026-12-30T09:00:00.000Z";
const times = (count: number) => Array.from({ length: count }, (_, i) => i);

const none = { count: 0, items: [] };
const quiet: Attention = {
  waiting: none,
  failedWhatsApp: none,
  failedSources: none,
  unanswered: none,
  newLeads: none,
  todayAppointments: none,
  appointmentRequests: none,
};

const waiting = (count: number, shown = count): Attention["waiting"] => ({
  count,
  items: times(shown).map((i) => ({
    id: `c${i}`,
    title: "Late order",
    contactName: `Customer ${i}`,
    lastMessageAt: NOW,
    lastCustomerMessage: "Where is it?",
  })),
});
const failed = (
  conversations: string[],
  count = conversations.length,
): Attention["failedWhatsApp"] => ({
  count,
  items: conversations.map((conversationId, i) => ({
    messageId: `m${i}`,
    conversationId,
    contactName: "Huda",
    createdAt: NOW,
  })),
});
const questions = (count: number): Attention["unanswered"] => ({
  count,
  items: times(Math.min(count, 5)).map((i) => ({
    id: `q${i}`,
    question: `Question ${i}`,
    occurrenceCount: 9 - i,
    agentId: "a1",
    agentName: "Noura",
  })),
});
const sources = (count: number): Attention["failedSources"] => ({
  count,
  items: times(count).map((i) => ({
    id: `s${i}`,
    name: `File ${i}`,
    agentId: "a1",
    agentName: "Noura",
  })),
});

const groupsOf = (attention: Partial<Attention>, agentCount = 1) =>
  needsYouGroups({
    t,
    attention: { ...quiet, ...attention },
    agentCount,
    paths,
    locale: "en",
  });
const only = (attention: Partial<Attention>, agentCount?: number) => {
  const [group, ...rest] = groupsOf(attention, agentCount);
  if (!group || rest.length > 0) throw new Error("expected one group");
  return group;
};

describe("needsYouGroups", () => {
  it("puts the longest wait first and marks a wait of over a day", () => {
    const hoursAgo = (hours: number) =>
      new Date(Date.parse(NOW) - hours * 60 * 60 * 1000).toISOString();
    const [group] = needsYouGroups({
      t,
      attention: {
        ...quiet,
        waiting: {
          count: 3,
          items: [14, 24, 7 * 24].map((hours) => ({
            id: `h${hours}`,
            title: null,
            contactName: "Huda",
            lastMessageAt: hoursAgo(hours),
            lastCustomerMessage: null,
          })),
        },
      },
      agentCount: 1,
      paths,
      locale: "en",
      now: Date.parse(NOW),
    });
    expect(group?.items.map(({ key, time }) => [key, time?.isLate])).toEqual([
      ["h168", true],
      ["h24", false],
      ["h14", false],
    ]);
  });

  it("names a guest as the inbox does, with their own words", () => {
    const [row] = waiting(1).items;
    const guest = { ...row!, title: null, contactName: null };
    const labels = (item: typeof guest) =>
      only({ waiting: { count: 1, items: [item] } }).items.map(
        ({ label, meta }) => [label, meta],
      );
    expect(labels(guest)).toEqual([["inbox.guest", "Where is it?"]]);
    expect(labels({ ...guest, lastCustomerMessage: null })).toEqual([
      ["inbox.guest", null],
    ]);
  });

  it("puts waiting customers first and what the agent could not do last", () => {
    const appointment = {
      id: "a",
      conversationId: "c",
      service: "Cleaning",
      startsAt: NOW,
      timezone: "Asia/Riyadh",
      contactName: null,
    };
    const groups = groupsOf({
      unanswered: questions(1),
      failedSources: sources(1),
      newLeads: {
        count: 1,
        items: [
          {
            id: "l",
            conversationId: null,
            name: null,
            phone: "+966500000014",
            email: null,
            createdAt: NOW,
          },
        ],
      },
      appointmentRequests: {
        count: 1,
        items: [{ ...appointment, requestedTimeText: null }],
      },
      todayAppointments: {
        count: 1,
        items: [{ ...appointment, status: "confirmed" }],
      },
      failedWhatsApp: failed(["c1"]),
      waiting: waiting(1),
    });
    expect(groups.map((group) => group.id)).toEqual([
      "waiting",
      "failedWhatsApp",
      "appointments",
      "appointmentRequests",
      "leads",
      "failedSources",
      "unanswered",
    ]);
    expect(groups.filter((g) => g.isFailure).map((g) => g.id)).toEqual([
      "failedWhatsApp",
      "failedSources",
    ]);
    expect(totalOf(groups)).toBe(7);
    // A lead from today and one from last week do not look the same.
    const lead = groups.find((group) => group.id === "leads")?.items[0];
    expect(lead?.time?.iso).toBe(NOW);
  });

  it("is empty on a quiet day", () => {
    expect(groupsOf({})).toEqual([]);
  });

  it("shows one row per conversation for failed WhatsApp messages", () => {
    const group = only({ failedWhatsApp: failed(["c1", "c2", "c1"]) });
    expect(group.count).toBe(3);
    expect(group.items.map((item) => item.key)).toEqual(["c1", "c2"]);
    // The merged message is behind a row: nothing is left out.
    expect(moreOf(group)).toEqual({ seeAll: null, hidden: 0 });
    // The server holds back what is past its limit.
    expect(moreOf(only({ failedWhatsApp: failed(["c1", "c1"], 6) }))).toEqual({
      seeAll: null,
      hidden: 4,
    });
  });

  it("offers all of them only when there is more than the rows", () => {
    expect(moreOf(only({ waiting: waiting(3) })).seeAll).toBeNull();
    expect(moreOf(only({ waiting: waiting(4) })).seeAll).toBe("phone");
    expect(moreOf(only({ waiting: waiting(12, 5) })).seeAll).toBe("always");
  });

  it("asks one agent's questions with the top one, and has no page for several", () => {
    const one = only({ unanswered: questions(7) }, 1);
    expect(one.items.map((item) => item.label)).toEqual(["Question 0"]);
    expect(one.page).toBe(paths.agents.unanswered("a1"));
    expect(moreOf(one)).toEqual({ seeAll: "always", hidden: 0 });

    const several = only({ unanswered: questions(7) }, 2);
    expect(several.items).toHaveLength(5);
    expect(several.items[0]?.meta).toBe("Noura");
    expect(moreOf(several)).toEqual({ seeAll: null, hidden: 2 });
  });
});

const level = (used: number, limit = 1000) =>
  creditsAlert({ used, limit }, "en");

describe("creditsAlert", () => {
  it("speaks from 90 %, and says when they are used up", () => {
    expect(level(899)).toBeNull();
    expect(level(900)).toEqual({ level: "high", percent: "90%" });
    // Not "100%" while some are left.
    expect(level(999)).toEqual({ level: "high", percent: "99%" });
    expect(level(1000)).toEqual({ level: "used" });
    expect(level(1200)).toEqual({ level: "used" });
  });

  it("says nothing without a limit", () => {
    expect(level(5, 0)).toBeNull();
  });
});

describe("isSetupNews", () => {
  const now = Date.parse(NOW);
  const daysAgo = (days: number) =>
    new Date(now - days * 24 * 60 * 60 * 1000).toISOString();

  it("lasts a week from the first conversation", () => {
    expect(isSetupNews(daysAgo(6), now)).toBe(true);
    expect(isSetupNews(daysAgo(8), now)).toBe(false);
    expect(isSetupNews(null, now)).toBe(false);
  });
});
