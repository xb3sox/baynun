/**
 * Issue #1093: an approved AI email draft is sent, or shown as failed. Its
 * send can stop at every step (a crash, a dropped connection, a refusal);
 * the customer never gets it twice unless staff accept that risk.
 *
 * Real Postgres; the mail transport is a fake.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  conversation,
  emailChannel,
  message,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { sweepEmailOutbox } from "../modules/channels/email/outbound";
import { sendEmailReply } from "../modules/channels/email/service";
import { pushChannelReply, retryMessageSend } from "../modules/inbox/service";

interface Mail {
  to: string;
  text: string;
  messageId: string;
}

const transport = vi.hoisted(() => ({
  /** What the mail server took. */
  mail: [] as unknown[],
  /** Runs before the mail server takes an email; throws to stop it. */
  before: null as (() => Promise<void> | void) | null,
  /** Thrown after the mail server took it: the answer never came back. */
  lostAnswer: null as Error | null,
}));
const mail = transport.mail as Mail[];

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendRawEmail: async (email: unknown) => {
    await transport.before?.();
    transport.mail.push(email);
    if (transport.lostAnswer) throw transport.lostAnswer;
  },
}));

const RUN_ID = crypto.randomUUID().slice(0, 8);
const WS = `draft-send-${RUN_ID}`;
const OTHER_WS = `draft-send-other-${RUN_ID}`;
const STAFF = { workspaceId: WS, userId: `staff-${RUN_ID}` };
const CUSTOMER = `huda-${RUN_ID}@customer.example`;

const dropped = () =>
  Object.assign(new Error("Connection closed"), { code: "ECONNECTION" });
const refusal = () =>
  Object.assign(new Error("Invalid login: 535"), {
    code: "EAUTH",
    responseCode: 535,
  });

const inboxes: Record<string, { agentId: string; channelId: string }> = {};

beforeAll(async () => {
  for (const id of [WS, OTHER_WS]) {
    await db
      .insert(organization)
      .values({ id, name: id, slug: id, createdAt: new Date() });
    const [bot] = await db
      .insert(agent)
      .values({ workspaceId: id, name: "Bot", slug: id, status: "active" })
      .returning();
    const [inbox] = await db
      .insert(emailChannel)
      .values({
        workspaceId: id,
        agentId: bot!.id,
        address: `help-${id}@shop.example`,
        inboundTokenHash: `hash-${id}`,
      })
      .returning();
    inboxes[id] = { agentId: bot!.id, channelId: inbox!.id };
  }
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, [WS, OTHER_WS]));
});

beforeEach(() => {
  mail.length = 0;
  transport.before = null;
  transport.lostAnswer = null;
});

/** An AI draft that waits for approval, on its own conversation. */
async function draft(workspaceId = WS) {
  const { agentId, channelId } = inboxes[workspaceId]!;
  const [chat] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId,
      visitorId: `em-${crypto.randomUUID()}`,
      channel: "email",
    })
    .returning({ id: conversation.id });
  const [row] = await db
    .insert(message)
    .values({
      conversationId: chat!.id,
      senderType: "agent",
      content: "We open at 9.",
      deliveryStatus: "pending",
      metadata: {
        email: {
          state: "draft",
          channelId,
          to: CUSTOMER,
          subject: "Re: Hours",
          inReplyTo: `<q-${chat!.id}@customer.example>`,
          references: [],
        },
      },
    })
    .returning({ id: message.id });
  return { id: row!.id, conversationId: chat!.id };
}

async function rowOf(id: string) {
  const [row] = await db.select().from(message).where(eq(message.id, id));
  return row!;
}

const approve = (id: string) =>
  sendEmailReply({
    workspaceId: WS,
    messageId: id,
    approvedBy: STAFF.userId,
  });

/** What "Send again" does, with or without accepting the duplicate risk. */
async function sendAgain(
  at: { id: string; conversationId: string },
  acceptDuplicateRisk = false,
) {
  const queued = await retryMessageSend(STAFF, at.conversationId, at.id, {
    acceptDuplicateRisk,
  });
  return pushChannelReply(STAFF, queued);
}

/** Holds the next send at the mail server until the test answers for it. */
function holdNextSend() {
  const answer: { accept?: () => void; refuse?: (error: Error) => void } = {};
  const reached = new Promise<void>((resolve) => {
    transport.before = () => {
      transport.before = null;
      resolve();
      return new Promise<void>((accept, refuse) => {
        Object.assign(answer, { accept, refuse });
      });
    };
  });
  return { answer, reached };
}

/** Moves the claim back in time, as if it was made then. */
const ageClaim = (id: string, interval: string) =>
  db
    .update(message)
    .set({
      metadata: sql`jsonb_set(${message.metadata}, '{email,sendingAt}', to_jsonb(clock_timestamp() - ${interval}::interval))`,
    })
    .where(
      and(
        eq(message.id, id),
        sql`${message.metadata} -> 'email' ? 'sendingAt'`,
      ),
    );

const sweep = () => sweepEmailOutbox({ workspaceId: WS });

const UNCONFIRMED = {
  deliveryStatus: "failed",
  metadata: { deliveryError: { code: "delivery_unconfirmed" } },
};

describe("Issue #1093: the process dies during the send", () => {
  /** The approval never gets past the mail server; the process is gone. */
  async function cutOff(step: "before the send" | "after the send") {
    const at = await draft();
    const { reached } = holdNextSend();
    void approve(at.id);
    await reached;
    // The server took it; nobody is left to record that.
    if (step === "after the send") mail.push({} as Mail);
    return at;
  }

  it.each(["before the send", "after the send"] as const)(
    "%s: shown as failed after a few minutes, sent again only on request",
    async (step) => {
      const at = await cutOff(step);
      const taken = mail.length;

      // Still within the time a slow mail server may take.
      await sweep();
      expect(await rowOf(at.id)).toMatchObject({
        deliveryStatus: "pending",
        metadata: { email: { state: "sending" } },
      });

      await ageClaim(at.id, "6 minutes");
      await sweep();
      await sweep();
      const failed = await rowOf(at.id);
      expect(failed).toMatchObject(UNCONFIRMED);
      expect(mail).toHaveLength(taken);
      // Stored before the send, so the customer's answer finds the thread.
      const { messageId } = failed.metadata!.email as { messageId: string };
      expect(failed.providerMessageId).toContain(messageId);

      // The first one may have arrived: staff are asked first.
      await expect(sendAgain(at)).rejects.toMatchObject({
        status: 409,
        code: "message.delivery_unconfirmed",
      });
      expect(mail).toHaveLength(taken);
      const sent = await sendAgain(at, true);
      expect(sent).toMatchObject({
        deliveryStatus: "sent",
        metadata: { email: { state: "sent", approvedBy: STAFF.userId } },
      });
      expect(sent.metadata).not.toHaveProperty("deliveryError");
      await sweep();
      expect(mail).toHaveLength(taken + 1);
      // The same Message-ID: a mail client can tell it is the same email.
      expect(mail.at(-1)).toMatchObject({ to: CUSTOMER, messageId });
    },
  );

  it("frees a draft left in sending for a day before claims were dated", async () => {
    const at = await draft();
    await db
      .update(message)
      .set({
        createdAt: sql`${message.createdAt} - interval '1 day'`,
        metadata: sql`jsonb_set(${message.metadata}, '{email,state}', '"sending"'::jsonb)`,
      })
      .where(eq(message.id, at.id));
    // When it was claimed is unknown: it gets the full few minutes from now.
    await sweep();
    expect((await rowOf(at.id)).deliveryStatus).toBe("pending");
    await ageClaim(at.id, "6 minutes");
    await sweep();
    expect(await rowOf(at.id)).toMatchObject(UNCONFIRMED);
    expect(mail).toHaveLength(0);

    // Two people send it again at once, and the worker runs too.
    const outcomes = await Promise.allSettled([
      sendAgain(at, true),
      sendAgain(at, true),
      sweep(),
    ]);
    expect(
      outcomes.slice(0, 2).filter(({ status }) => status === "fulfilled"),
    ).toHaveLength(1);
    await sweep();
    expect(mail).toHaveLength(1);
    expect((await rowOf(at.id)).deliveryStatus).toBe("sent");
  });

  it("finishes a second send the process died before", async () => {
    const at = await cutOff("before the send");
    await db
      .update(message)
      .set({ createdAt: sql`${message.createdAt} - interval '6 minutes'` })
      .where(eq(message.id, at.id));
    await ageClaim(at.id, "6 minutes");
    await sweep();
    // Stored as wanted again, then the process is gone.
    await retryMessageSend(STAFF, at.conversationId, at.id, {
      acceptDuplicateRisk: true,
    });
    await Promise.all([sweep(), sweep()]);
    await sweep();
    expect(mail).toHaveLength(1);
    expect((await rowOf(at.id)).deliveryStatus).toBe("sent");
  });

  it("never emails a draft nobody approved, however old", async () => {
    const at = await draft();
    await db
      .update(message)
      .set({ createdAt: sql`${message.createdAt} - interval '2 days'` })
      .where(eq(message.id, at.id));
    await sweep();
    await sweep();
    expect(mail).toHaveLength(0);
    expect(await rowOf(at.id)).toMatchObject({
      deliveryStatus: "pending",
      metadata: { email: { state: "draft" } },
    });
  });
});

describe("Issue #1093: the mail server's answer", () => {
  it.each([
    ["the connection drops", dropped()],
    ["an error that says nothing", new Error("boom")],
  ])(
    "%s: it may have been sent, so it is not a draft again",
    async (_, error) => {
      const at = await draft();
      transport.lostAnswer = error;
      await expect(approve(at.id)).rejects.toMatchObject({
        status: 502,
        code: "email.delivery_unconfirmed",
      });
      expect(await rowOf(at.id)).toMatchObject(UNCONFIRMED);
      transport.lostAnswer = null;

      // Approving it again sends nothing: only an accepted risk does.
      await expect(approve(at.id)).rejects.toMatchObject({ status: 404 });
      await expect(sendAgain(at)).rejects.toMatchObject({ status: 409 });
      await sweep();
      expect(mail).toHaveLength(1);
      await sendAgain(at, true);
      expect(mail).toHaveLength(2);
      expect(mail[1]!.messageId).toBe(mail[0]!.messageId);
    },
  );

  it("refuses it: a draft again, and one approval sends it", async () => {
    const at = await draft();
    transport.before = () => {
      throw refusal();
    };
    await expect(approve(at.id)).rejects.toMatchObject({
      status: 502,
      code: "email.send_failed",
    });
    const back = await rowOf(at.id);
    expect(back).toMatchObject({
      deliveryStatus: "pending",
      metadata: { email: { state: "draft", lastError: "Error" } },
    });
    expect(back.metadata!.email).not.toHaveProperty("approvedBy");
    transport.before = null;
    // Not claimed any more: the worker leaves it to staff.
    await sweep();
    expect(mail).toHaveLength(0);
    await approve(at.id);
    expect(mail).toHaveLength(1);
  });

  it("an answer that comes after the draft was given up changes nothing it should not", async () => {
    // Too late to say it failed: staff sent it again meanwhile.
    const at = await draft();
    const { answer, reached } = holdNextSend();
    const first = approve(at.id).catch((error: unknown) => error);
    await reached;
    await ageClaim(at.id, "6 minutes");
    await sweep();
    await sendAgain(at, true);
    expect(mail).toHaveLength(1);
    answer.refuse?.(refusal());
    await first;
    expect((await rowOf(at.id)).deliveryStatus).toBe("sent");
    await sweep();
    expect(mail).toHaveLength(1);
  });

  it("a send confirmed after it was given up shows as sent", async () => {
    const at = await draft();
    const { answer, reached } = holdNextSend();
    const first = approve(at.id);
    await reached;
    await ageClaim(at.id, "6 minutes");
    await sweep();
    expect(await rowOf(at.id)).toMatchObject(UNCONFIRMED);
    answer.accept?.();
    await first;
    const row = await rowOf(at.id);
    expect(row.deliveryStatus).toBe("sent");
    expect(row.metadata).not.toHaveProperty("deliveryError");
    await expect(sendAgain(at, true)).rejects.toMatchObject({ status: 409 });
    expect(mail).toHaveLength(1);
  });
});

describe("Issue #1093: whose draft it is", () => {
  it("touches nothing of another workspace", async () => {
    const theirs = await draft(OTHER_WS);
    await db
      .update(message)
      .set({
        metadata: sql`jsonb_set(jsonb_set(${message.metadata}, '{email,state}', '"sending"'::jsonb), '{email,sendingAt}', to_jsonb(clock_timestamp() - interval '1 day'))`,
      })
      .where(eq(message.id, theirs.id));
    await sweep();
    expect((await rowOf(theirs.id)).deliveryStatus).toBe("pending");
    await sweepEmailOutbox({ workspaceId: OTHER_WS });
    expect(await rowOf(theirs.id)).toMatchObject(UNCONFIRMED);
    await expect(sendAgain(theirs, true)).rejects.toMatchObject({
      status: 404,
    });
    expect(mail).toHaveLength(0);
  });
});
