import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { inArray } from "@workspace/db";
import {
  agent,
  channelConnection,
  conversation,
  message,
  organization,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { DEFAULT_WHATSAPP_FEES_USD } from "../modules/admin/margins/calc";
import { getWorkspaceWhatsAppTemplateCounts } from "../modules/admin/margins/queries";
import {
  getWorkspaceWhatsAppFees,
  isWhatsAppFeePassThrough,
  shapeWhatsAppFees,
} from "../modules/billing/whatsapp-fees";

/**
 * Issue #413: the usage page's WhatsApp fee line reuses the margin report's
 * template counts and rate card (#588), in SAR halalas, and stays hidden
 * (null) until the owner passes fees through. Each run uses its own month
 * in a past year, so other suites' messages never land in it.
 */
const RUN_ID = crypto.randomUUID().slice(0, 8);
const YEAR = 1901 + Math.floor(Math.random() * 90);
const at = (day: string) => new Date(`${YEAR}-${day}T12:00:00.000Z`);
const ON = { WHATSAPP_FEES_PASS_THROUGH: "true" };
const orgIds: string[] = [];

describe("shapeWhatsAppFees", () => {
  const config = {
    whatsappFeesUsd: { marketing: 0.04, utility: 0.01, authentication: 0.02 },
    sarPerUsd: 3.75,
  };

  it("prices each category and converts to halalas once", () => {
    expect(
      shapeWhatsAppFees(
        [
          { workspaceId: "w", category: "marketing", count: 10 },
          { workspaceId: "w", category: "utility", count: 3 },
          { workspaceId: "w", category: "authentication", count: 1 },
        ],
        config,
      ),
    ).toEqual({
      messages: 14,
      // (0.40 + 0.03 + 0.02) USD × 3.75 = 1.6875 SAR
      amount: 169,
      currency: "sar",
    });
  });

  it("charges a deleted or unknown template at the marketing rate", () => {
    expect(
      shapeWhatsAppFees(
        [
          { workspaceId: "w", category: null, count: 1 },
          { workspaceId: "w", category: "service", count: 1 },
        ],
        config,
      ),
    ).toEqual({ messages: 2, amount: 30, currency: "sar" });
  });

  it("is zero with no template messages", () => {
    expect(shapeWhatsAppFees([], config)).toEqual({
      messages: 0,
      amount: 0,
      currency: "sar",
    });
    expect(
      shapeWhatsAppFees(
        [{ workspaceId: "w", category: "utility", count: 0 }],
        config,
      ),
    ).toEqual({ messages: 0, amount: 0, currency: "sar" });
  });
});

describe("isWhatsAppFeePassThrough", () => {
  it("is off unless the owner sets it to true", () => {
    expect(isWhatsAppFeePassThrough({})).toBe(false);
    expect(
      isWhatsAppFeePassThrough({ WHATSAPP_FEES_PASS_THROUGH: "false" }),
    ).toBe(false);
    expect(isWhatsAppFeePassThrough({ WHATSAPP_FEES_PASS_THROUGH: "" })).toBe(
      false,
    );
    expect(isWhatsAppFeePassThrough(ON)).toBe(true);
    expect(
      isWhatsAppFeePassThrough({ WHATSAPP_FEES_PASS_THROUGH: " TRUE " }),
    ).toBe(true);
  });
});

describe("getWorkspaceWhatsAppFees", () => {
  let workspaceId: string;
  let otherId: string;
  let foreignId: string;
  let foreignTemplateId = "";
  const templateIds = new Map<string, string>();

  beforeAll(async () => {
    const insertOrg = async (label: string) => {
      const id = `wafees-${label}-${RUN_ID}`;
      await db
        .insert(organization)
        .values({ id, name: id, slug: id, createdAt: new Date() });
      orgIds.push(id);
      return id;
    };
    workspaceId = await insertOrg("main");
    otherId = await insertOrg("other");
    foreignId = await insertOrg("foreign");

    const seed = async (
      id: string,
      rows: {
        delivery: "delivered" | "read" | "failed" | "sent";
        template?: "utility" | "deleted" | "none" | "foreign";
        day?: string;
      }[],
    ) => {
      const [agentRow] = await db
        .insert(agent)
        .values({ workspaceId: id, name: "Agent", slug: `agent-${id}` })
        .returning({ id: agent.id });
      const [connection] = await db
        .insert(channelConnection)
        .values({
          workspaceId: id,
          agentId: agentRow!.id,
          phoneNumberId: `pn-${id}`,
          sandbox: true,
        })
        .returning({ id: channelConnection.id });
      const [template] = await db
        .insert(whatsappTemplate)
        .values({
          workspaceId: id,
          connectionId: connection!.id,
          name: "order_update",
          languageCode: "ar",
          category: "utility",
          bodyText: "Order {{1}}",
        })
        .returning({ id: whatsappTemplate.id });
      const [chat] = await db
        .insert(conversation)
        .values({
          workspaceId: id,
          agentId: agentRow!.id,
          visitorId: `vis-${id}`,
          channel: "whatsapp",
        })
        .returning({ id: conversation.id });
      templateIds.set(id, template!.id);
      await db.insert(message).values(
        rows.map((row) => {
          const kind = row.template ?? "utility";
          return {
            conversationId: chat!.id,
            senderType: "agent" as const,
            content: "Order 1",
            deliveryStatus: row.delivery,
            metadata:
              kind === "none"
                ? null
                : {
                    whatsappTemplate: {
                      templateId:
                        kind === "deleted"
                          ? "tpl_deleted"
                          : kind === "foreign"
                            ? foreignTemplateId
                            : template!.id,
                      name: "order_update",
                      languageCode: "ar",
                      parameters: ["1"],
                    },
                  },
            createdAt: at(row.day ?? "03-05"),
          };
        }),
      );
    };

    await seed(workspaceId, [
      { delivery: "delivered" },
      { delivery: "read" },
      { delivery: "delivered", template: "deleted" },
      // Not charged: undelivered, a free service reply, another month.
      { delivery: "failed" },
      { delivery: "sent" },
      { delivery: "delivered", template: "none" },
      { delivery: "delivered", day: "02-27" },
    ]);
    // Another workspace's template messages never count here.
    await seed(otherId, [{ delivery: "delivered" }, { delivery: "read" }]);
    foreignTemplateId = templateIds.get(otherId)!;
    // A message naming another workspace's (utility) template: that
    // template must not set its rate, so it counts as unknown (marketing).
    await seed(foreignId, [{ delivery: "delivered", template: "foreign" }]);
  });

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
  });

  it("is null without a workspace id, never every workspace's fees", async () => {
    expect(
      await getWorkspaceWhatsAppFees("", { now: at("03-20"), source: ON }),
    ).toBeNull();
    await expect(
      getWorkspaceWhatsAppTemplateCounts(db, at("03-01"), at("03-31"), ""),
    ).rejects.toThrow("workspaceId is required");
  });

  it("never counts another workspace's messages", async () => {
    const counts = await getWorkspaceWhatsAppTemplateCounts(
      db,
      new Date(`${YEAR}-03-01T00:00:00.000Z`),
      new Date(`${YEAR}-04-01T00:00:00.000Z`),
      otherId,
    );
    expect(counts).toEqual([
      { workspaceId: otherId, category: "utility", count: 2 },
    ]);
  });

  it("ignores a template that belongs to another workspace", async () => {
    const counts = await getWorkspaceWhatsAppTemplateCounts(
      db,
      new Date(`${YEAR}-03-01T00:00:00.000Z`),
      new Date(`${YEAR}-04-01T00:00:00.000Z`),
      foreignId,
    );
    expect(counts).toEqual([
      { workspaceId: foreignId, category: null, count: 1 },
    ]);
  });

  it("is null while fees are not passed through", async () => {
    expect(
      await getWorkspaceWhatsAppFees(workspaceId, {
        now: at("03-20"),
        source: {},
      }),
    ).toBeNull();
  });

  it("bills this month's delivered templates of the workspace only, in SAR", async () => {
    const fees = await getWorkspaceWhatsAppFees(workspaceId, {
      now: at("03-20"),
      source: ON,
    });
    const usd =
      2 * DEFAULT_WHATSAPP_FEES_USD.utility +
      DEFAULT_WHATSAPP_FEES_USD.marketing;
    expect(fees).toEqual({
      messages: 3,
      amount: Math.round(usd * 3.75 * 100),
      currency: "sar",
    });
  });

  it("uses the configured rate card and SAR rate", async () => {
    const fees = await getWorkspaceWhatsAppFees(workspaceId, {
      now: at("03-20"),
      source: {
        ...ON,
        WHATSAPP_TEMPLATE_FEES_USD: "utility=0.1,marketing=0.2",
        BILLING_SAR_PER_USD: "4",
      },
    });
    // (2 × 0.1 + 0.2) USD × 4 = 1.60 SAR
    expect(fees).toEqual({ messages: 3, amount: 160, currency: "sar" });
  });
});
