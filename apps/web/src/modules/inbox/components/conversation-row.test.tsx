// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";

import { mount, unmountAll } from "../lib/test-dom";
import { ConversationRow } from "./conversation-row";

import type { ConversationSummary } from "../lib/types";
import type { ComponentProps } from "react";

const copy = vi.hoisted((): { t?: unknown } => ({}));

vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: copy.t, i18n: { language: "en" } }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children, ...props }: ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("./presence-indicator", () => ({ RowPresence: () => null }));

const NOW = Date.UTC(2026, 11, 31, 9);

const conversation: ConversationSummary = {
  id: "c1",
  agentId: "agent",
  agentName: "Agent",
  channel: "widget",
  status: "active",
  handlingMode: "ai",
  priority: "normal",
  pinned: false,
  pinnedAt: null,
  csatRating: null,
  ownerRating: null,
  unreadCount: 0,
  title: null,
  escalationReason: null,
  lastMessageAt: new Date(NOW - 60_000).toISOString(),
  createdAt: new Date(NOW - 120_000).toISOString(),
  waitingSince: null,
  lastMessage: { content: "Hello", senderType: "visitor" },
  lastCustomerMessage: "Hello",
  labels: [],
  customStatus: null,
  contact: null,
  assignee: null,
  team: null,
  parentConversationId: null,
  mergedIntoId: null,
  sla: null,
};

const show = async (
  changes: Partial<ConversationSummary>,
  props: Partial<ComponentProps<typeof ConversationRow>> = {},
) => {
  const { host } = await mount(
    <ul>
      <ConversationRow
        conversation={{ ...conversation, ...changes }}
        href="/c1"
        now={NOW}
        selected={false}
        onCheckedChange={() => undefined}
        {...props}
      />
    </ul>,
  );
  // What is on screen, without the words only a screen reader gets.
  const seen = host.cloneNode(true) as HTMLElement;
  for (const hidden of seen.querySelectorAll(".sr-only")) hidden.remove();
  return { host, seen: seen.textContent ?? "" };
};

const last = (content: string) => ({
  lastMessage: { content, senderType: "agent" as const },
  lastCustomerMessage: null,
});

const previewOf = (host: HTMLElement) => ({
  line: host.querySelector("p"),
  message: host.querySelector("p bdi"),
});

describe("a conversation in the list", () => {
  beforeEach(async () => {
    const { t } = await getTranslation({
      locale: "en",
      ns: ["dashboard", "common"],
    });
    copy.t = t;
  });
  afterEach(unmountAll);

  it("starts the preview where the name does, and runs it its own way", async () => {
    const arabic = previewOf((await show(last("العود المعتق نفد"))).host);
    // "Agent:" belongs to the screen, only the message to its own language.
    expect(arabic.line?.hasAttribute("dir")).toBe(false);
    expect(arabic.line?.firstElementChild?.textContent).toBe("Agent: ");
    expect(arabic.message?.getAttribute("dir")).toBe("rtl");
    expect(arabic.line?.textContent).toBe("Agent: العود المعتق نفد");
    // No letters: the number reads in order.
    const number = previewOf((await show(last("+966 50 123 4567"))).host);
    expect(number.message?.hasAttribute("dir")).toBe(false);
    expect(number.message?.textContent).toBe("+966 50 123 4567");
  });

  it("tells guests apart by their own last words", async () => {
    const asked = {
      ...last("A teammate will reply here."),
      lastCustomerMessage: "Do you open on Friday?",
    };
    const guest = previewOf((await show(asked)).host);
    expect(guest.line?.textContent).toBe("Do you open on Friday?");
    // Someone with a name is known already: the newest message is the news.
    const known = previewOf(
      (
        await show({
          ...asked,
          contact: {
            id: "p1",
            name: "Noura",
            email: null,
            phone: null,
            externalId: null,
          },
        })
      ).host,
    );
    expect(known.line?.textContent).toBe("Agent: A teammate will reply here.");
    // The customer said nothing yet.
    const silent = previewOf(
      (await show({ ...last("Welcome"), lastCustomerMessage: null })).host,
    );
    expect(silent.line?.textContent).toBe("Agent: Welcome");
  });

  it("calls an internal ticket by its title, not by the customer", async () => {
    const contact = {
      id: "p1",
      name: "Noura",
      email: null,
      phone: null,
      externalId: null,
    };
    const title = "Refund a double charge";
    const ticket = await show({ contact, title, parentConversationId: "c0" });
    expect(ticket.seen).toContain(title);
    expect(ticket.seen).not.toContain("Noura");
    expect(ticket.host.textContent).toContain("Internal ticket");
    expect(ticket.host.querySelector("svg.lucide-ticket")).not.toBeNull();
    const conversationRow = await show({ contact, title });
    expect(conversationRow.seen).toContain("Noura");
    expect(conversationRow.host.textContent).not.toContain("Internal ticket");
  });

  it("shows the short state, and reads the whole one out", async () => {
    const { host } = await show({
      status: "waiting",
      waitingSince: conversation.lastMessageAt,
    });
    expect(host.textContent).toContain("Waiting for a teammate");
    const short = [...host.querySelectorAll('[aria-hidden="true"]')].filter(
      (element) => element.textContent === "Waiting",
    );
    expect(short).toHaveLength(1);
  });

  it("says that a word is the priority, and that a name has it", async () => {
    const { host } = await show({
      status: "human_handling",
      priority: "high",
      assignee: { id: "reem", name: "Reem Ali", email: "r@x.co", image: null },
    });
    expect(host.textContent).toContain("Priority: High");
    expect(host.textContent).toContain("Assigned to: Reem");
    expect(host.querySelectorAll("li svg.lucide-flag")).toHaveLength(1);
  });

  it("marks the open one that left the list, and keeps it out of a selection", async () => {
    const listed = await show({ status: "closed" }, { isSelecting: true });
    expect(listed.seen).not.toContain("Resolved");
    expect(listed.host.querySelector('[role="checkbox"]')).not.toBeNull();
    const kept = await show(
      { status: "closed" },
      { isSelecting: true, isKept: true, selected: true },
    );
    expect(kept.seen).toContain("Resolved");
    expect(kept.host.querySelector('[role="checkbox"]')).toBeNull();
    expect(kept.host.querySelector("a")?.getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("says who has the open one after it was taken over", async () => {
    const taken = (id: string) =>
      show(
        {
          status: "human_handling",
          assignee: { id, name: "Reem Ali", email: "r@x.co", image: null },
        },
        { isKept: true, selected: true, currentUserId: "me" },
      );
    expect((await taken("me")).seen).toContain("You are answering");
    const other = (await taken("reem")).seen;
    expect(other).toContain("Reem");
    expect(other).not.toContain("With a teammate");
  });
});
