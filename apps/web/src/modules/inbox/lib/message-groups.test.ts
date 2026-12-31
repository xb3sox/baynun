import { describe, expect, it } from "vitest";

import { groupMessages, splitByDay, unseenByVisitor } from "./message-groups";

const CHAT = { id: "c1", channel: "whatsapp" };

type Message = Parameters<typeof groupMessages>[0][number];

const at = (minutes: number) =>
  new Date(2026, 11, 1, 9, 0, 0).getTime() + minutes * 60_000;

const message = (
  id: string,
  minutes: number,
  overrides: Partial<Message> = {},
): Message => ({
  id,
  conversationId: "c1",
  senderType: "visitor",
  senderRef: null,
  createdAt: new Date(at(minutes)).toISOString(),
  deliveryStatus: "sent",
  metadata: null,
  ...overrides,
});

const staff = (id: string, minutes: number, overrides: Partial<Message> = {}) =>
  message(id, minutes, {
    senderType: "human",
    senderRef: "nora",
    ...overrides,
  });

/** Each turn as its message ids, from where names and times are shown. */
const turns = (messages: Message[], chat = CHAT) => {
  const out: string[][] = [];
  for (const { message: item, startsGroup } of groupMessages(messages, chat)) {
    if (startsGroup) out.push([]);
    out.at(-1)?.push(item.id);
  }
  return out;
};

describe("splitByDay", () => {
  const DAY = 24 * 60;
  const daysOf = (messages: Message[]) =>
    splitByDay(groupMessages(messages, CHAT)).map(
      ({ start, startedAt, messages: turns }) => ({
        start,
        startedAt,
        ids: turns.map(({ message: item }) => item.id),
      }),
    );

  it("puts each message under its own day, and counts through the thread", () => {
    const thread = [
      message("a", 0),
      staff("b", 5),
      message("c", DAY),
      message("d", 3 * DAY),
      staff("e", 3 * DAY + 1),
    ];
    expect(daysOf(thread)).toEqual([
      { start: 0, startedAt: thread[0]!.createdAt, ids: ["a", "b"] },
      { start: 2, startedAt: thread[2]!.createdAt, ids: ["c"] },
      { start: 3, startedAt: thread[3]!.createdAt, ids: ["d", "e"] },
    ]);
    expect(daysOf([])).toEqual([]);
  });

  it("names a day the same after older messages of it load", () => {
    const names = (messages: Message[]) =>
      splitByDay(groupMessages(messages, CHAT)).map(({ day }) => day);
    const late = [message("b", 60), message("c", DAY)];
    expect(names([message("a", 0), ...late])).toEqual(names(late));
  });
});

describe("groupMessages", () => {
  it("puts one name over, and one time under, messages sent together", () => {
    const grouped = groupMessages(
      [message("a", 0), message("b", 1), message("c", 4)],
      CHAT,
    );
    expect(grouped.map((item) => item.startsGroup)).toEqual([
      true,
      false,
      false,
    ]);
    expect(grouped.map((item) => item.endsGroup)).toEqual([false, false, true]);
  });

  it("starts again for another person, another kind, a gap or a system line", () => {
    expect(
      turns([
        message("a", 0),
        staff("b", 1),
        staff("c", 2, { senderRef: "omar" }),
        // The same teammate, but the customer never sees this one.
        staff("note", 3, { senderRef: "omar", senderType: "note" }),
        // Every note says that it is one.
        staff("note2", 3, { senderRef: "omar", senderType: "note" }),
        staff("d", 4, { senderRef: "omar" }),
        staff("late", 9, { senderRef: "omar" }),
        message("s1", 10, { senderType: "system" }),
        message("s2", 10, { senderType: "system" }),
      ]),
    ).toEqual([
      ["a"],
      ["b"],
      ["c"],
      ["note"],
      ["note2"],
      ["d"],
      ["late"],
      ["s1"],
      ["s2"],
    ]);
  });

  it("starts each day, and each merged conversation, again", () => {
    const midnight = 15 * 60;
    const grouped = groupMessages(
      [
        message("a", midnight - 1),
        message("b", midnight + 1),
        message("merged", midnight + 2, { conversationId: "c2" }),
      ],
      CHAT,
    );
    expect(grouped.map((item) => item.startsDay)).toEqual([true, true, false]);
    expect(grouped.every((item) => item.startsGroup)).toBe(true);
  });

  it("keeps a line of its own under the message it is about", () => {
    const failed = staff("failed", 0, { deliveryStatus: "failed" });
    const queued = staff("queued", 1, { deliveryStatus: "pending" });
    const emailed = staff("emailed", 2, {
      metadata: { email: { state: "sent", to: "huda@example.com" } },
    });
    const last = staff("last", 3);
    expect(turns([failed, queued, emailed, last])).toEqual([
      ["failed"],
      ["queued"],
      ["emailed"],
      ["last"],
    ]);

    const cited = message("cited", 0, {
      senderType: "agent",
      metadata: { webSources: [{ url: "https://example.com", title: "" }] },
    });
    const plain = message("plain", 1, { senderType: "agent" });
    expect(turns([cited, plain])).toEqual([["cited"], ["plain"]]);
    expect(turns([plain, { ...cited, createdAt: plain.createdAt }])).toEqual([
      ["plain", "cited"],
    ]);
  });

  it("says once that the website chat has not shown the last replies", () => {
    const chat = { id: "c1", channel: "widget" };
    const read = staff("read", 0, { deliveryStatus: "read" });
    const grouped = groupMessages([read, staff("b", 1), staff("c", 2)], chat);
    expect(grouped.map((item) => item.notSeen)).toEqual([false, true, true]);
    expect(turns([read, staff("b", 1), staff("c", 2)], chat)).toEqual([
      ["read"],
      ["b", "c"],
    ]);
  });
});

type ThreadMessages = Parameters<typeof unseenByVisitor>[0];

const isUnseen = (
  message: ThreadMessages[number],
  conversation: { id: string; channel: string },
  thread: ThreadMessages,
) => unseenByVisitor(thread, conversation).has(message.id);

describe("unseenByVisitor (#1025)", () => {
  const WIDGET = { id: "c1", channel: "widget" };
  const reply = {
    id: "s1",
    conversationId: "c1",
    senderType: "human",
    deliveryStatus: "sent",
    metadata: null,
  };
  const visitor = { ...reply, id: "v1", senderType: "visitor" };

  it("is true for a staff reply the website or hosted chat has not loaded", () => {
    expect(isUnseen(reply, WIDGET, [visitor, reply])).toBe(true);
    expect(
      isUnseen(reply, { ...WIDGET, channel: "hosted" }, [visitor, reply]),
    ).toBe(true);
  });

  it("is false once loaded, or once the visitor wrote again", () => {
    const read = { ...reply, deliveryStatus: "read" };
    expect(isUnseen(read, WIDGET, [visitor, read])).toBe(false);
    // Replies sent before this was recorded: the answer shows they were seen.
    expect(isUnseen(reply, WIDGET, [reply, visitor])).toBe(false);
  });

  it("reads each merged conversation on its own", () => {
    // The thread also holds the messages of conversations merged into it.
    const merged = { ...reply, id: "s2", conversationId: "c2" };
    const mergedVisitor = { ...visitor, id: "v2", conversationId: "c2" };
    expect(isUnseen(merged, WIDGET, [reply, merged])).toBe(false);
    expect(isUnseen(reply, WIDGET, [reply, mergedVisitor])).toBe(true);
  });

  it("says nothing where it is not known", () => {
    expect(isUnseen(reply, { ...WIDGET, channel: "email" }, [reply])).toBe(
      false,
    );
    expect(isUnseen(reply, { ...WIDGET, channel: "whatsapp" }, [reply])).toBe(
      false,
    );
    const ai = { ...reply, senderType: "agent" };
    expect(isUnseen(ai, WIDGET, [ai])).toBe(false);
    const emailed = {
      ...reply,
      metadata: { appointmentNotice: { channel: "email" } },
    };
    expect(isUnseen(emailed, WIDGET, [emailed])).toBe(false);
  });
});
