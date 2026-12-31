/**
 * Issue #1123: a WhatsApp campaign while staff merge or erase its people.
 * The campaign held a recipient and wanted the contact, the merge held the
 * contact and wanted the recipient: Postgres cancelled one of the two (40P01).
 * And a merge deleted the merged contact's place in the campaign. Nothing
 * reaches Meta: messages stop in the outbox.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  channelConnection,
  contact,
  contactSegment,
  message,
  organization,
  whatsappCampaign,
  whatsappCampaignRecipient,
  whatsappOptOut,
  whatsappSendJob,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { mergeContacts } from "../modules/contacts/service";
import { eraseContact } from "../modules/privacy/service";
import {
  recordCampaignReply,
  runCampaignPass,
} from "../modules/whatsapp/campaigns";

vi.mock("@workspace/storage/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/storage/server")>()),
  listObjects: async () => ({ paths: [] }),
  deleteObject: async () => undefined,
}));

const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-6);
const WS = `campaign-merge-${RUN_ID}`;
const OTHER_WS = `campaign-merge-other-${RUN_ID}`;
const ACTOR = { workspaceId: WS, userId: `staff-${RUN_ID}` };
const ROUNDS = 15;
const PAIRS = 6;
const LIMITS = { perConnectionPerMinute: 1e6, inFlightPerConnection: 1e6 };

let connectionId: string;
let templateId: string;
let segmentId: string;
let seq = 0;

beforeAll(async () => {
  await db.insert(organization).values(
    [WS, OTHER_WS].map((id) => ({
      id,
      name: id,
      slug: id,
      createdAt: new Date(),
    })),
  );
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: WS, name: "Bot", slug: WS, status: "active" })
    .returning();
  const [number] = await db
    .insert(channelConnection)
    .values({
      workspaceId: WS,
      agentId: bot!.id,
      phoneNumberId: `campaign-merge-${RUN_ID}`,
      sandbox: true,
      messagingLimit: null,
      status: "connected",
    })
    .returning();
  connectionId = number!.id;
  const [template] = await db
    .insert(whatsappTemplate)
    .values({
      workspaceId: WS,
      connectionId,
      name: "offer",
      languageCode: "ar",
      category: "marketing",
      bodyText: "عرض هذا الأسبوع",
      status: "approved",
    })
    .returning();
  templateId = template!.id;
  const [segment] = await db
    .insert(contactSegment)
    .values({ workspaceId: WS, name: "Everyone", filter: {} })
    .returning();
  segmentId = segment!.id;
}, 60_000);

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, [WS, OTHER_WS]));
});

const phone = () => {
  seq += 1;
  return `+9665${RUN_DIGITS.slice(-3)}${String(seq).padStart(5, "0")}`;
};

async function addContact(phoneNumber: string | null) {
  const [row] = await db
    .insert(contact)
    .values({ workspaceId: WS, name: "Person", phone: phoneNumber })
    .returning({ id: contact.id });
  return row!.id;
}

/** `source` has the phone; staff merge it into `kept`, which has none. */
async function pair() {
  // Either one may be locked first: ids are random, the merge sorts them.
  return { kept: await addContact(null), source: await addContact(phone()) };
}

type Pair = Awaited<ReturnType<typeof pair>>;
type RecipientRow = typeof whatsappCampaignRecipient.$inferInsert;

async function addCampaign(
  status: "scheduled" | "running",
  recipients: Pick<RecipientRow, "contactId" | "status" | "skipReason">[] = [],
) {
  const [row] = await db
    .insert(whatsappCampaign)
    .values({
      workspaceId: WS,
      name: "Offer",
      connectionId,
      templateId,
      templateName: "offer",
      templateLanguage: "ar",
      segmentId,
      status,
      scheduledAt: new Date(Date.now() - 60 * 60_000),
      startedAt: status === "running" ? new Date() : null,
    })
    .returning({ id: whatsappCampaign.id });
  if (recipients.length > 0) {
    await db.insert(whatsappCampaignRecipient).values(
      recipients.map((recipient) => ({
        workspaceId: WS,
        campaignId: row!.id,
        ...recipient,
      })),
    );
  }
  return row!.id;
}

const merge = ({ kept, source }: Pair) => mergeContacts(ACTOR, kept, source);
const pass = () => runCampaignPass({ workspaceId: WS, limits: LIMITS });

async function finish(campaignId: string) {
  for (let i = 0; i < 5; i += 1) {
    await pass();
    const [row] = await db
      .select({ status: whatsappCampaign.status })
      .from(whatsappCampaign)
      .where(eq(whatsappCampaign.id, campaignId));
    if (row!.status === "completed") return;
  }
  throw new Error("The campaign did not finish");
}

const placesOf = (campaignId: string) =>
  db
    .select({
      contactId: whatsappCampaignRecipient.contactId,
      status: whatsappCampaignRecipient.status,
      skipReason: whatsappCampaignRecipient.skipReason,
    })
    .from(whatsappCampaignRecipient)
    .where(eq(whatsappCampaignRecipient.campaignId, campaignId));

/** Messages of the campaign handed to the outbox. */
async function sendsOf(campaignId: string) {
  const rows = await db
    .select({ id: whatsappSendJob.id, metadata: message.metadata })
    .from(whatsappSendJob)
    .innerJoin(message, eq(message.id, whatsappSendJob.messageId))
    .where(eq(whatsappSendJob.workspaceId, WS));
  return rows.filter((row) => row.metadata?.campaignId === campaignId).length;
}

const sentOnce = (contactId: string) => ({
  contactId,
  status: "queued",
  skipReason: null,
});

const byContact = <T extends { contactId: string }>(rows: T[]) =>
  [...rows].sort((a, b) => (a.contactId < b.contactId ? -1 : 1));

const clearContacts = () =>
  db.delete(contact).where(eq(contact.workspaceId, WS));

describe("Issue #1123: a campaign while staff merge its people", () => {
  it.each([
    ["one of the two is in the campaign", ["source"]],
    ["both are in the same batch", ["kept", "source"]],
  ] as const)(
    "sends once to each person when %s",
    async (_name, members) => {
      const error = vi.spyOn(logger, "error");
      for (let round = 0; round < ROUNDS; round += 1) {
        const pairs = await Promise.all(Array.from({ length: PAIRS }, pair));
        const id = await addCampaign(
          "running",
          pairs.flatMap((one) =>
            members.map((member) => ({ contactId: one[member] })),
          ),
        );
        await Promise.all([pass(), ...pairs.map(merge)]);
        await finish(id);
        expect(byContact(await placesOf(id))).toEqual(
          byContact(pairs.map((one) => sentOnce(one.kept))),
        );
        expect(await sendsOf(id)).toBe(PAIRS);
      }
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    },
    180_000,
  );

  it("sends once to each person when the campaign starts meanwhile", async () => {
    const error = vi.spyOn(logger, "error");
    for (let round = 0; round < ROUNDS; round += 1) {
      await clearContacts();
      const pairs = await Promise.all(Array.from({ length: PAIRS }, pair));
      const id = await addCampaign("scheduled");
      await Promise.all([pass(), ...pairs.map(merge)]);
      await finish(id);
      expect(byContact(await placesOf(id))).toEqual(
        byContact(pairs.map((one) => sentOnce(one.kept))),
      );
      expect(await sendsOf(id)).toBe(PAIRS);
    }
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  }, 180_000);

  it("goes on with the others while a merge holds a contact", async () => {
    const held = await pair();
    const free = await addContact(phone());
    const id = await addCampaign("running", [
      { contactId: held.source },
      { contactId: free },
    ]);
    await db.transaction(async (tx) => {
      await tx
        .select({ id: contact.id })
        .from(contact)
        .where(eq(contact.id, held.source))
        .for("update");
      expect(await pass()).toMatchObject({ queued: 1, skipped: 0 });
    });
    expect(byContact(await placesOf(id))).toEqual(
      byContact([
        { contactId: held.source, status: "pending", skipReason: null },
        sentOnce(free),
      ]),
    );
    await merge(held);
    await finish(id);
    expect(byContact(await placesOf(id))).toEqual(
      byContact([sentOnce(held.kept), sentOnce(free)]),
    );
  });
});

describe("Issue #1123: a merged person's place in a campaign", () => {
  it("does not send again to a person who got it under the other contact", async () => {
    const one = await pair();
    const id = await addCampaign("running", [{ contactId: one.source }]);
    await pass();
    await db
      .insert(whatsappCampaignRecipient)
      .values({ workspaceId: WS, campaignId: id, contactId: one.kept });
    await db
      .update(whatsappCampaign)
      .set({ status: "running" })
      .where(eq(whatsappCampaign.id, id));

    await merge(one);
    await finish(id);
    expect(await placesOf(id)).toEqual([sentOnce(one.kept)]);
    expect(await sendsOf(id)).toBe(1);
  });

  it("sends to a person left out only for the phone the merge brings", async () => {
    const one = await pair();
    const id = await addCampaign("running", [
      { contactId: one.kept, status: "skipped", skipReason: "no_phone" },
      { contactId: one.source },
    ]);
    await merge(one);
    await finish(id);
    expect(await placesOf(id)).toEqual([sentOnce(one.kept)]);
  });

  it.each(["kept", "source"] as const)(
    "sends nothing when the %s contact opted out",
    async (who) => {
      const one = await pair();
      await db.insert(whatsappOptOut).values({
        workspaceId: WS,
        connectionId,
        contactId: one[who],
        optedOut: true,
        eventAt: new Date(),
        keyword: "stop",
      });
      const id = await addCampaign("running", [
        { contactId: one.kept },
        { contactId: one.source },
      ]);
      await merge(one);
      await finish(id);
      expect(await placesOf(id)).toEqual([
        {
          contactId: one.kept,
          status: "skipped",
          skipReason: "contact_opted_out",
        },
      ]);
      expect(await sendsOf(id)).toBe(0);
    },
  );

  it("counts the reply the person sends after the merge", async () => {
    const one = await pair();
    const id = await addCampaign("running", [{ contactId: one.source }]);
    await finish(id);
    const [sent] = await db
      .select({ messageId: whatsappCampaignRecipient.messageId })
      .from(whatsappCampaignRecipient)
      .where(eq(whatsappCampaignRecipient.campaignId, id));
    await db
      .update(message)
      .set({ deliveryStatus: "delivered" })
      .where(eq(message.id, sent!.messageId!));
    await merge(one);
    expect(
      await recordCampaignReply({
        workspaceId: WS,
        connectionId,
        contactId: one.kept,
      }),
    ).toBe(true);
  });

  it("moves no place in another workspace", async () => {
    const [stranger] = await db
      .insert(contact)
      .values({ workspaceId: OTHER_WS, name: "Stranger", phone: phone() })
      .returning({ id: contact.id });
    const kept = await addContact(null);
    await expect(merge({ kept, source: stranger!.id })).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("Issue #1123: a campaign while a contact is erased", () => {
  it("finishes both", async () => {
    const error = vi.spyOn(logger, "error");
    for (let round = 0; round < ROUNDS; round += 1) {
      const people = await Promise.all(
        Array.from({ length: PAIRS }, () => addContact(phone())),
      );
      const id = await addCampaign(
        "running",
        people.map((contactId) => ({ contactId })),
      );
      const [gone, ...left] = people;
      await Promise.all([
        pass(),
        eraseContact({ workspaceId: WS, contactId: gone!, actor: ACTOR }),
      ]);
      await finish(id);
      expect(byContact(await placesOf(id))).toEqual(
        byContact(left.map(sentOnce)),
      );
    }
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  }, 180_000);

  it("keeps nothing of a contact of the segment that is gone", async () => {
    await clearContacts();
    const people = await Promise.all([1, 2].map(() => addContact(phone())));
    const id = await addCampaign("scheduled");
    await Promise.all([
      pass(),
      eraseContact({ workspaceId: WS, contactId: people[0]!, actor: ACTOR }),
    ]);
    await finish(id);
    expect(await placesOf(id)).toEqual([sentOnce(people[1]!)]);
    expect(
      await db
        .select({ id: contact.id })
        .from(contact)
        .where(and(eq(contact.workspaceId, WS), eq(contact.id, people[0]!))),
    ).toEqual([]);
  });
});
