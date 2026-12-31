/**
 * Issue #145: staff actions on appointment requests tell the customer on the
 * conversation's channel (widget read, WhatsApp outbox, email), idempotently,
 * in the agent's language and the appointment's time zone; the double-confirm
 * guard; and the `conversationId` filters + inbox detail ids for #63.
 * Routes go through `appRouter` with real sessions; email is mocked at the
 * package boundary (no mail server in tests).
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

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  appointmentRequest,
  channelConnection,
  contact,
  conversation,
  lead,
  message,
  organization,
  user,
  whatsappSendJob,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  appointmentNoticeText,
  formatNoticeTime,
  notifyCustomerOfAppointment,
  resolveNoticeTimeZone,
} from "../modules/appointments/customer-notice";
import {
  EMAIL_MAX_AGE_MS,
  MAX_EMAIL_ATTEMPTS,
  noticeEmailBackoffMs,
  processNextNoticeEmail,
  sweepNoticeEmails,
} from "../modules/appointments/notice-email";
import { getEnrichedConversationMessages } from "../modules/chat/service";
import { templatePayloadOf } from "../modules/whatsapp/outbox";

import type { AppointmentNews } from "@workspace/email";

const mail = vi.hoisted(() => ({
  configured: false,
  fail: false,
  delayMs: 0,
  sent: [] as {
    to: string;
    locale?: string;
    body: string;
    appointment?: AppointmentNews;
  }[],
}));

vi.mock("@workspace/email/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/email/server")>();
  return {
    ...actual,
    isEmailConfigured: () => mail.configured,
    sendEmail: async (input: {
      to: string;
      locale?: string;
      variables: { body: string; appointment?: AppointmentNews };
    }) => {
      if (mail.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, mail.delayMs));
      }
      if (mail.fail) throw new Error("smtp down");
      mail.sent.push({
        to: input.to,
        locale: input.locale,
        body: input.variables.body,
        appointment: input.variables.appointment,
      });
    },
  };
});

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `i145-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

function call(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return Promise.resolve(
    appRouter.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: actor.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
        ...headers,
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
}

async function json<T = Record<string, unknown>>(
  res: Response | Promise<Response>,
  status: number,
): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect({ status: r.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const res = await call(owner, "POST", "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  const { id } = await json<{ id: string }>(res, 200);
  orgIds.push(id);
  return id;
}

let ownerA: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentEn: typeof agent.$inferSelect;
let agentAr: typeof agent.$inferSelect;
let agentNoLang: typeof agent.$inferSelect;

const appts = (org: string) => `/api/organizations/${org}/appointments`;

/** A distinct time per appointment so the double-confirm guard stays out. */
let slot = 0;
function nextTime(): Date {
  slot += 1;
  return new Date(Date.UTC(2031, 0, 1, 9, 0) + slot * 60 * 60 * 1000);
}

async function seed(
  options: {
    channel?: (typeof conversation.$inferInsert)["channel"];
    agentRow?: typeof agent.$inferSelect;
    requestedAt?: Date | null;
    contactEmail?: string;
    leadEmail?: string;
    windowOpen?: boolean;
    timezone?: string;
    service?: string | null;
    /** A real WhatsApp connection id for the thread key (templates). */
    connectionId?: string;
  } = {},
) {
  const agentRow = options.agentRow ?? agentEn;
  const channel = options.channel ?? "widget";
  const [c] = options.contactEmail
    ? await db
        .insert(contact)
        .values({ workspaceId: orgA, email: options.contactEmail })
        .returning()
    : [];
  const suffix = crypto.randomUUID().slice(0, 8);
  const [conv] = await db
    .insert(conversation)
    .values({
      workspaceId: orgA,
      agentId: agentRow.id,
      visitorId:
        channel === "whatsapp"
          ? `wa:${options.connectionId ?? `conn-${suffix}`}:ct-${suffix}`
          : `v-${suffix}`,
      channel,
      contactId: c?.id ?? null,
    })
    .returning();
  if (channel === "whatsapp") {
    await db.insert(message).values({
      conversationId: conv!.id,
      senderType: "visitor",
      content: "hello",
      createdAt: options.windowOpen
        ? new Date()
        : new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    });
  }
  if (options.leadEmail) {
    await db.insert(lead).values({
      workspaceId: orgA,
      agentId: agentRow.id,
      conversationId: conv!.id,
      visitorId: conv!.visitorId,
      email: options.leadEmail,
    });
  }
  const [row] = await db
    .insert(appointmentRequest)
    .values({
      workspaceId: orgA,
      agentId: agentRow.id,
      conversationId: conv!.id,
      contactId: c?.id ?? null,
      service: options.service === undefined ? null : options.service,
      requestedAt:
        options.requestedAt === undefined ? nextTime() : options.requestedAt,
      ...(options.timezone ? { timezone: options.timezone } : {}),
    })
    .returning();
  return row!;
}

/** A database time in the past (UTC, like `next_attempt_at`). */
const past = () => sql`(now() at time zone 'utc') - interval '1 second'`;

/** Takes a queued test notice out of the outbox so later sweeps skip it. */
async function settle(messageId: string) {
  await db
    .update(message)
    .set({ deliveryStatus: "sent", nextAttemptAt: null })
    .where(eq(message.id, messageId));
}

/**
 * The staff action's transaction commits the notice, then the process dies
 * before the post-commit send: `afterCommit` never runs.
 */
async function crashAfterCommit(
  row: typeof appointmentRequest.$inferSelect,
  action: "cancel" | "confirm" = "cancel",
) {
  const status = action === "cancel" ? "cancelled" : "confirmed";
  const at = action === "cancel" ? row.confirmedAt : row.requestedAt;
  const result = await db.transaction(async (tx) => {
    await tx
      .update(appointmentRequest)
      .set({ status, confirmedAt: at })
      .where(eq(appointmentRequest.id, row.id));
    return notifyCustomerOfAppointment(tx, {
      workspaceId: orgA,
      staffUserId: ownerA.id,
      appointment: row,
      action,
      status,
      at,
    });
  });
  expect(result.afterCommit).toBeTypeOf("function");
  const stored = await notices(row.conversationId);
  return stored[stored.length - 1]!;
}

async function outboxRow(messageId: string) {
  const [row] = await db
    .select()
    .from(message)
    .where(eq(message.id, messageId));
  return row!;
}

/** Customer-visible notices stored for a conversation. */
async function notices(conversationId: string) {
  const rows = await db
    .select()
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "human"),
      ),
    )
    .orderBy(message.createdAt);
  return rows;
}

type ActionResponse = {
  appointment: { status: string; confirmedAt: string | null };
  customerNotice: {
    deliveredTo: string | null;
    notReached: string | null;
    repeated: boolean;
    pending: boolean;
  } | null;
};

function act(
  appointmentId: string,
  action: string,
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return call(
    ownerA,
    "POST",
    `${appts(orgA)}/${appointmentId}/${action}`,
    body,
    headers,
  );
}

/** Staff confirm the time they see (an AI-read time is never implicit). */
function confirmShown(
  row: { id: string; requestedAt: Date | null },
  body: Record<string, unknown> = {},
) {
  return act(row.id, "confirm", {
    ...(row.requestedAt ? { time: row.requestedAt.toISOString() } : {}),
    ...body,
  });
}

beforeAll(async () => {
  [ownerA, ownerB] = await Promise.all([signIn("owner-a"), signIn("owner-b")]);
  orgA = await createOrg(ownerA, `i145-a-${RUN_ID}`);
  orgB = await createOrg(ownerB, `i145-b-${RUN_ID}`);
  const created = await db
    .insert(agent)
    .values([
      {
        workspaceId: orgA,
        name: "En",
        slug: `i145-en-${RUN_ID}`,
        branding: { language: "en" },
      },
      {
        workspaceId: orgA,
        name: "Ar",
        slug: `i145-ar-${RUN_ID}`,
        branding: { language: "ar" },
      },
      { workspaceId: orgA, name: "None", slug: `i145-none-${RUN_ID}` },
    ])
    .returning();
  [agentEn, agentAr, agentNoLang] = created as [
    typeof agent.$inferSelect,
    typeof agent.$inferSelect,
    typeof agent.$inferSelect,
  ];
}, 60_000);

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

beforeEach(() => {
  mail.configured = false;
  mail.fail = false;
  mail.delayMs = 0;
  mail.sent = [];
});

describe("Issue #145: notice text, language and time zone", () => {
  it("renders in the zone, with the day that zone sees (UTC day differs)", () => {
    // 22:30 UTC on 2 Jan is 01:30 on 3 Jan in Riyadh (+03:00).
    const at = new Date("2030-01-02T22:30:00Z");
    const en = formatNoticeTime(at, "en", "Asia/Riyadh");
    expect(en.time).toContain("3");
    expect(en.time).toContain("January");
    expect(en.time).toContain("Thursday");
    expect(en.time).toContain("2030");
    // Day before month, as everywhere else in the app, and which half of it.
    expect(en.time).toMatch(/^Thursday, 3 January 2030 at 1:30\sam$/);
    expect(en.time).not.toContain("Wednesday");
    expect(en.zone).toBe("Riyadh time");

    const ar = formatNoticeTime(at, "ar", "Asia/Riyadh");
    expect(ar.time).toContain("يناير");
    expect(ar.time).toContain("الخميس");
    // Latin digits, as in the rest of the app.
    expect(ar.time).toMatch(/2030/);
    expect(ar.time).not.toMatch(/[٠-٩]/);
    // The name itself comes with the runtime, and may change with it.
    expect(ar.zone).toMatch(/^[\p{L} ]+$/u);
    expect(ar.zone).not.toContain("الرسمي");

    // Same instant in UTC is still 2 January.
    // A WhatsApp template may be in a language with a 24-hour clock.
    const fr = formatNoticeTime(at, "fr", "Asia/Riyadh");
    expect(fr.time).not.toMatch(/[AP]M/i);

    const utc = formatNoticeTime(at, "en", "UTC");
    expect(utc.time).toContain("Wednesday");
    expect(utc.time).toMatch(/10:30/);
  });

  it("falls back to the platform zone for an invalid stored zone", () => {
    expect(resolveNoticeTimeZone("Not/AZone", null)).toBe("Asia/Riyadh");
    expect(resolveNoticeTimeZone("", null)).toBe("Asia/Riyadh");
    expect(resolveNoticeTimeZone("Asia/Dubai", null)).toBe("Asia/Dubai");
  });

  it("requires every caller to pass the workspace zone", () => {
    // A call without it would silently skip the workspace zone (issue #213).
    // @ts-expect-error the workspace zone argument is required
    expect(resolveNoticeTimeZone("")).toBe("Asia/Riyadh");
    expect(resolveNoticeTimeZone("", "Europe/London")).toBe("Europe/London");
  });

  it("uses the requested language, else the platform default", async () => {
    const at = new Date("2030-01-02T22:30:00Z");
    const ar = await appointmentNoticeText({
      action: "confirm",
      locale: "ar",
      at,
      timeZone: "Asia/Riyadh",
      service: null,
    });
    expect(ar.language).toBe("ar");
    expect(ar.text).toContain("تم تأكيد موعدك");
    const en = await appointmentNoticeText({
      action: "reschedule",
      locale: "en",
      at,
      timeZone: "Asia/Riyadh",
      service: "Cleaning",
    });
    expect(en.text).toContain("Cleaning");
    expect(en.text).toContain("moved to");
    const rejected = await appointmentNoticeText({
      action: "reject",
      locale: "en",
      at: null,
      timeZone: "Asia/Riyadh",
      service: null,
    });
    expect(rejected.text).toContain("Reply to this message");
  });
});

describe("Issue #145: customer notices on staff actions", () => {
  it("widget: the visitor read returns the notice as a staff reply, never internal rows or metadata", async () => {
    const a = await seed({ requestedAt: new Date("2031-06-02T22:30:00Z") });
    const res = await json<ActionResponse>(confirmShown(a), 200);
    expect(res.appointment.status).toBe("confirmed");
    expect(res.customerNotice).toEqual({
      deliveredTo: "widget",
      notReached: null,
      repeated: false,
      pending: false,
    });

    const visible = await getEnrichedConversationMessages({
      conversationId: a.conversationId,
      workspaceId: orgA,
    });
    const notice = visible.find((m) => m.senderType === "human");
    expect(notice?.content).toContain("Your appointment is confirmed for");
    // Riyadh sees 3 June (UTC is still 2 June).
    expect(notice?.content).toContain("Tuesday");
    expect(notice?.content).toMatch(/\bJune 3\b|\b3 June\b/);
    expect(notice?.deliveryStatus).toBe("sent");
    // The staff timeline row stays internal.
    expect(visible.some((m) => m.senderType === "system")).toBe(false);
    expect(
      visible.some((m) =>
        m.content.startsWith("Appointment request confirmed"),
      ),
    ).toBe(false);
  });

  it("hosted chat is delivered like the widget; Arabic agent gets Arabic", async () => {
    const a = await seed({ channel: "hosted", agentRow: agentAr });
    const res = await json<ActionResponse>(act(a.id, "cancel"), 200);
    expect(res.customerNotice?.deliveredTo).toBe("widget");
    const [n] = await notices(a.conversationId);
    expect(n?.content).toContain("تم إلغاء موعدك");
  });

  it("language: agent language wins over the request locale; without one, the request locale is used", async () => {
    const en = await seed({ agentRow: agentEn });
    await json(act(en.id, "reject", {}, { "accept-language": "ar" }), 200);
    expect((await notices(en.conversationId))[0]?.content).toContain("Sorry");

    const none = await seed({ agentRow: agentNoLang });
    await json(
      act(none.id, "reject", {}, { cookie: `${ownerA.cookie}; locale=ar` }),
      200,
    );
    expect((await notices(none.conversationId))[0]?.content).toContain("نعتذر");
  });

  it("WhatsApp inside the window: queued through the outbox", async () => {
    const a = await seed({ channel: "whatsapp", windowOpen: true });
    const res = await json<ActionResponse>(confirmShown(a), 200);
    expect(res.customerNotice).toMatchObject({
      deliveredTo: "whatsapp",
      notReached: null,
    });
    const [n] = await notices(a.conversationId);
    expect(n?.deliveryStatus).toBe("pending");
    const jobs = await db
      .select()
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, n!.id));
    expect(jobs).toHaveLength(1);

    // A repeat reports the current state: queued, then failed by the worker.
    const later = "2031-08-08T10:00:00+03:00";
    await json(act(a.id, "reschedule", { time: later }), 200);
    const queued = await json<ActionResponse>(
      act(a.id, "reschedule", { time: later }),
      200,
    );
    expect(queued.customerNotice).toMatchObject({
      deliveredTo: "whatsapp",
      repeated: true,
      pending: true,
    });
    const latest = (await notices(a.conversationId)).at(-1)!;
    await db
      .update(message)
      .set({
        deliveryStatus: "failed",
        metadata: sql`${message.metadata} || '{"deliveryError":{"code":"outside_service_window"}}'::jsonb`,
      })
      .where(eq(message.id, latest.id));
    const failed = await json<ActionResponse>(
      act(a.id, "reschedule", { time: later }),
      200,
    );
    expect(failed.customerNotice).toEqual({
      deliveredTo: null,
      notReached: "outside_window",
      repeated: true,
      pending: false,
    });
  });

  it("WhatsApp outside the window: the action succeeds, the notice is failed and staff are told", async () => {
    const a = await seed({ channel: "whatsapp", windowOpen: false });
    const res = await json<ActionResponse>(
      act(a.id, "reschedule", { time: "2031-03-04T10:00:00+03:00" }),
      200,
    );
    expect(res.appointment.status).toBe("rescheduled");
    expect(res.customerNotice).toEqual({
      deliveredTo: null,
      notReached: "outside_window",
      repeated: false,
      pending: false,
    });
    const [n] = await notices(a.conversationId);
    expect(n?.deliveryStatus).toBe("failed");
    expect(n?.metadata).toMatchObject({
      deliveryError: { code: "outside_service_window" },
    });
    const jobs = await db
      .select()
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, n!.id));
    expect(jobs).toHaveLength(0);

    // A retry of the same action reports the same, without a second notice.
    const again = await json<ActionResponse>(
      act(a.id, "reschedule", { time: "2031-03-04T10:00:00+03:00" }),
      200,
    );
    expect(again.customerNotice).toEqual({
      deliveredTo: null,
      notReached: "outside_window",
      repeated: true,
      pending: false,
    });
    expect(await notices(a.conversationId)).toHaveLength(1);
  });

  describe("Issue #212: an approved template outside the window", () => {
    let phone = 0;
    async function connection() {
      phone += 1;
      const [conn] = await db
        .insert(channelConnection)
        .values({
          workspaceId: orgA,
          agentId: agentEn.id,
          phoneNumberId: `i212-${RUN_ID}-${phone}`,
          status: "connected",
        })
        .returning();
      return conn!;
    }

    type TemplateJson = { id: string; appointmentNotice: string | null };
    const templatesPath = (connectionId: string) =>
      `/api/organizations/${orgA}/whatsapp/connections/${connectionId}/templates`;
    async function mapTemplate(
      connectionId: string,
      body: Record<string, unknown>,
    ) {
      return (
        await json<{ template: TemplateJson }>(
          call(ownerA, "POST", templatesPath(connectionId), {
            category: "utility",
            languageCode: "en",
            ...body,
          }),
          201,
        )
      ).template;
    }

    it("sends the template mapped to the action, filled with time, zone and service", async () => {
      const conn = await connection();
      const template = await mapTemplate(conn.id, {
        name: "appt_moved",
        bodyText: "Your {{3}} visit moved to {{1}} ({{2}}).",
        appointmentNotice: "reschedule",
      });
      expect(template.appointmentNotice).toBe("reschedule");

      const a = await seed({
        channel: "whatsapp",
        windowOpen: false,
        service: "Cleaning",
        connectionId: conn.id,
        timezone: "Asia/Riyadh",
      });
      const res = await json<ActionResponse>(
        act(a.id, "reschedule", { time: "2031-04-14T10:00:00+03:00" }),
        200,
      );
      expect(res.customerNotice).toEqual({
        deliveredTo: "whatsapp",
        notReached: null,
        repeated: false,
        pending: false,
      });
      const [n] = await notices(a.conversationId);
      expect(n?.deliveryStatus).toBe("pending");
      expect(n?.content).toMatch(/^Your Cleaning visit moved to .*2031.*10:00/);
      expect(n?.content).not.toContain("{{");
      expect(n?.metadata).toMatchObject({
        whatsappTemplate: {
          templateId: template.id,
          name: "appt_moved",
          languageCode: "en",
        },
      });
      const params = templatePayloadOf(n?.metadata)?.parameters;
      expect(params).toHaveLength(3);
      expect(params?.[2]).toBe("Cleaning");
      const jobs = await db
        .select()
        .from(whatsappSendJob)
        .where(eq(whatsappSendJob.messageId, n!.id));
      expect(jobs).toHaveLength(1);

      // No template mapped to cancel: the current behaviour stays.
      const cancelled = await json<ActionResponse>(act(a.id, "cancel"), 200);
      expect(cancelled.customerNotice).toMatchObject({
        deliveredTo: null,
        notReached: "outside_window",
      });
      const last = (await notices(a.conversationId)).at(-1)!;
      expect(last.metadata).not.toHaveProperty("whatsappTemplate");
    });

    it("inside the window the plain text goes out, not the template", async () => {
      const conn = await connection();
      await mapTemplate(conn.id, {
        name: "appt_confirmed",
        bodyText: "Confirmed for {{1}}.",
        appointmentNotice: "confirm",
      });
      const a = await seed({
        channel: "whatsapp",
        windowOpen: true,
        connectionId: conn.id,
      });
      await json(confirmShown(a), 200);
      const [n] = await notices(a.conversationId);
      expect(n?.metadata).not.toHaveProperty("whatsappTemplate");
      expect(n?.content).not.toContain("Confirmed for");
    });

    it("prefers the notice's language; skips unapproved templates and missing values", async () => {
      const conn = await connection();
      const en = await mapTemplate(conn.id, {
        name: "appt_confirmed",
        bodyText: "Confirmed for {{1}}.",
        appointmentNotice: "confirm",
      });
      const ar = await mapTemplate(conn.id, {
        name: "appt_confirmed",
        languageCode: "ar_SA",
        bodyText: "تم تأكيد موعدك {{1}}",
        appointmentNotice: "confirm",
      });

      const arabic = await seed({
        channel: "whatsapp",
        agentRow: agentAr,
        connectionId: conn.id,
      });
      await json(confirmShown(arabic), 200);
      const [arNotice] = await notices(arabic.conversationId);
      expect(arNotice?.metadata).toMatchObject({
        whatsappTemplate: { templateId: ar.id, languageCode: "ar_SA" },
      });
      expect(arNotice?.content).toContain("تم تأكيد موعدك");

      const english = await seed({
        channel: "whatsapp",
        connectionId: conn.id,
      });
      await json(confirmShown(english), 200);
      const [enNotice] = await notices(english.conversationId);
      expect(enNotice?.metadata).toMatchObject({
        whatsappTemplate: { templateId: en.id },
      });

      // A paused template is never sent.
      await db
        .update(whatsappTemplate)
        .set({ status: "paused" })
        .where(inArray(whatsappTemplate.id, [en.id, ar.id]));
      const paused = await seed({ channel: "whatsapp", connectionId: conn.id });
      const res = await json<ActionResponse>(confirmShown(paused), 200);
      expect(res.customerNotice).toMatchObject({
        notReached: "outside_window",
      });

      // A template that needs the service is skipped when there is none.
      await mapTemplate(conn.id, {
        name: "appt_cancel",
        bodyText: "Your {{3}} visit on {{1}} ({{2}}) was cancelled.",
        appointmentNotice: "cancel",
      });
      const noService = await seed({
        channel: "whatsapp",
        connectionId: conn.id,
      });
      await json(confirmShown(noService), 200);
      const cancel = await json<ActionResponse>(
        act(noService.id, "cancel"),
        200,
      );
      expect(cancel.customerNotice).toMatchObject({
        notReached: "outside_window",
      });
    });

    it("one template per connection, action and language; at most 3 variables", async () => {
      const conn = await connection();
      const first = await mapTemplate(conn.id, {
        name: "appt_cancel_a",
        bodyText: "Cancelled.",
        appointmentNotice: "cancel",
      });
      const second = await mapTemplate(conn.id, {
        name: "appt_cancel_b",
        bodyText: "Your visit was cancelled.",
        appointmentNotice: "cancel",
      });
      const rows = await db
        .select()
        .from(whatsappTemplate)
        .where(inArray(whatsappTemplate.id, [first.id, second.id]));
      expect(
        Object.fromEntries(rows.map((r) => [r.id, r.appointmentNotice])),
      ).toEqual({ [first.id]: null, [second.id]: "cancel" });

      // Mapping back through an update takes it over again; null unmaps.
      const moved = await json<{ template: TemplateJson }>(
        call(ownerA, "PATCH", `${templatesPath(conn.id)}/${first.id}`, {
          appointmentNotice: "cancel",
        }),
        200,
      );
      expect(moved.template.appointmentNotice).toBe("cancel");
      const unmapped = await json<{ template: TemplateJson }>(
        call(ownerA, "PATCH", `${templatesPath(conn.id)}/${first.id}`, {
          appointmentNotice: null,
        }),
        200,
      );
      expect(unmapped.template.appointmentNotice).toBeNull();

      const tooMany = await call(ownerA, "POST", templatesPath(conn.id), {
        name: "appt_too_many",
        category: "utility",
        languageCode: "en",
        bodyText: "{{1}} {{2}} {{3}} {{4}}",
        appointmentNotice: "confirm",
      });
      expect(tooMany.status).toBe(400);
      expect(await tooMany.text()).toContain(
        "whatsapp.template_appointment_variables",
      );
    });
  });

  it("email: only when configured and an address is known (contact, else lead)", async () => {
    // No provider: skipped silently, staff told "no channel".
    const unconfigured = await seed({
      channel: "api",
      contactEmail: `c-${RUN_ID}@x.test`,
    });
    const r1 = await json<ActionResponse>(act(unconfigured.id, "cancel"), 200);
    expect(r1.customerNotice).toEqual({
      deliveredTo: null,
      notReached: "no_channel",
      repeated: false,
      pending: false,
    });
    expect(await notices(unconfigured.conversationId)).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);

    mail.configured = true;
    // Configured but no address anywhere.
    const noAddress = await seed({ channel: "api" });
    const r2 = await json<ActionResponse>(act(noAddress.id, "cancel"), 200);
    expect(r2.customerNotice?.notReached).toBe("no_channel");

    // Lead email (no contact), Arabic agent.
    const viaLead = await seed({
      channel: "api",
      agentRow: agentAr,
      leadEmail: `l-${RUN_ID}@x.test`,
    });
    const r3 = await json<ActionResponse>(confirmShown(viaLead), 200);
    expect(r3.customerNotice).toEqual({
      deliveredTo: "email",
      notReached: null,
      repeated: false,
      pending: false,
    });
    expect(mail.sent).toEqual([
      expect.objectContaining({ to: `l-${RUN_ID}@x.test`, locale: "ar" }),
    ]);
    expect(mail.sent[0]?.body).toContain("تم تأكيد موعدك");
    // The email names the business, the service and the time in its zone.
    const store = `i145-a-${RUN_ID}`;
    expect(mail.sent[0]?.appointment).toEqual({
      store,
      status: "confirmed",
      service: viaLead.service,
      at: viaLead.requestedAt!.toISOString(),
      timeZone: resolveNoticeTimeZone(viaLead.timezone, null),
    });

    // Moved: the new time. Cancelled: still says whose appointment it was.
    const moved = nextTime();
    await json<ActionResponse>(
      act(viaLead.id, "reschedule", { time: moved.toISOString() }),
      200,
    );
    expect(mail.sent[1]?.appointment).toMatchObject({
      status: "rescheduled",
      at: moved.toISOString(),
    });
    await json<ActionResponse>(act(viaLead.id, "cancel"), 200);
    expect(mail.sent[2]?.appointment).toMatchObject({
      store,
      status: "cancelled",
    });
    const [stored] = await notices(viaLead.conversationId);
    expect(stored?.deliveryStatus).toBe("sent");

    // Provider failure after commit: the action stands; the email stays
    // queued for a retry and staff are told it is still being sent.
    mail.fail = true;
    const failing = await seed({
      channel: "api",
      contactEmail: `f-${RUN_ID}@x.test`,
    });
    const r4 = await json<ActionResponse>(act(failing.id, "cancel"), 200);
    expect(r4.appointment.status).toBe("cancelled");
    expect(r4.customerNotice).toEqual({
      deliveredTo: "email",
      notReached: null,
      repeated: false,
      pending: true,
    });
    const [queued] = await notices(failing.conversationId);
    expect(queued).toMatchObject({
      deliveryStatus: "pending",
      deliveryAttempts: 1,
    });
    expect(queued!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    await settle(queued!.id);
  });

  it("email retry: a notice left pending (crash after commit) is sent once on retry; an in-flight claim is not sent twice", async () => {
    mail.configured = true;
    const a = await seed({
      channel: "api",
      contactEmail: `p-${RUN_ID}@x.test`,
    });
    const time = "2031-07-07T10:00:00+03:00";
    await json(act(a.id, "reschedule", { time }), 200);
    expect(mail.sent).toHaveLength(1);
    const [n] = await notices(a.conversationId);

    // Simulate a crash after the commit: still pending, its lease over.
    await db
      .update(message)
      .set({ deliveryStatus: "pending", nextAttemptAt: past() })
      .where(eq(message.id, n!.id));
    const retry = await json<ActionResponse>(
      act(a.id, "reschedule", { time }),
      200,
    );
    expect(retry.customerNotice).toEqual({
      deliveredTo: "email",
      notReached: null,
      repeated: true,
      pending: false,
    });
    expect(mail.sent).toHaveLength(2);
    expect(await notices(a.conversationId)).toHaveLength(1);
    expect((await notices(a.conversationId))[0]?.deliveryStatus).toBe("sent");

    // A fresh claim (another request is sending): the retry sends nothing.
    await db
      .update(message)
      .set({
        deliveryStatus: "pending",
        nextAttemptAt: sql`(now() at time zone 'utc') + interval '2 minutes'`,
      })
      .where(eq(message.id, n!.id));
    const inFlight = await json<ActionResponse>(
      act(a.id, "reschedule", { time }),
      200,
    );
    expect(mail.sent).toHaveLength(2);
    expect(inFlight.customerNotice).toMatchObject({
      deliveredTo: "email",
      pending: true,
      repeated: true,
    });
    await settle(n!.id);
  });

  it("widget conversations never email, even with an address and a provider", async () => {
    mail.configured = true;
    const a = await seed({ contactEmail: `w-${RUN_ID}@x.test` });
    const res = await json<ActionResponse>(act(a.id, "cancel"), 200);
    expect(res.customerNotice?.deliveredTo).toBe("widget");
    expect(mail.sent).toHaveLength(0);
  });

  it("is idempotent per status and time; a real change notifies again; complete never notifies", async () => {
    const a = await seed();
    await json(confirmShown(a), 200);
    const first = "2031-05-05T10:00:00+03:00";
    await json(act(a.id, "reschedule", { time: first }), 200);
    const repeat = await json<ActionResponse>(
      act(a.id, "reschedule", { time: first }),
      200,
    );
    expect(repeat.customerNotice).toMatchObject({
      deliveredTo: "widget",
      repeated: true,
      pending: false,
    });
    expect(await notices(a.conversationId)).toHaveLength(2);

    // Moving away and back is a change the customer must hear about.
    await json(
      act(a.id, "reschedule", { time: "2031-05-06T10:00:00+03:00" }),
      200,
    );
    await json(act(a.id, "reschedule", { time: first }), 200);
    expect(await notices(a.conversationId)).toHaveLength(4);

    const done = await json<ActionResponse>(act(a.id, "complete"), 200);
    expect(done.customerNotice).toBeNull();
    expect(await notices(a.conversationId)).toHaveLength(4);
  });
});

describe("Issue #145: double-confirm guard", () => {
  it("blocks a second confirm at the same agent time with 409 unless overridden", async () => {
    const at = new Date("2031-09-09T07:00:00Z");
    const first = await seed({ requestedAt: at });
    const second = await seed({ requestedAt: at });
    const otherAgent = await seed({ requestedAt: at, agentRow: agentAr });
    await json(confirmShown(first), 200);

    const blocked = await json<{ code: string }>(confirmShown(second), 409);
    expect(blocked.code).toBe("appointment.time_taken");
    // Nothing changed and nobody was told.
    const [still] = await db
      .select({ status: appointmentRequest.status })
      .from(appointmentRequest)
      .where(eq(appointmentRequest.id, second.id));
    expect(still?.status).toBe("requested");
    expect(await notices(second.conversationId)).toHaveLength(0);

    // Rescheduling onto the taken time is the same accident.
    const third = await seed();
    await json(act(third.id, "reschedule", { time: at.toISOString() }), 409);

    // Another agent's calendar is separate.
    await json(confirmShown(otherAgent), 200);

    // Explicit override: services can run in parallel.
    const forced = await json<ActionResponse>(
      confirmShown(second, { override: true }),
      200,
    );
    expect(forced.appointment.status).toBe("confirmed");

    // A cancelled appointment frees its time.
    const freed = new Date("2031-09-10T07:00:00Z");
    const x = await seed({ requestedAt: freed });
    const y = await seed({ requestedAt: freed });
    await json(confirmShown(x), 200);
    await json(act(x.id, "cancel"), 200);
    await json(confirmShown(y), 200);
  });

  it("concurrent confirms of the same slot: exactly one wins", async () => {
    const at = new Date("2031-10-10T07:00:00Z");
    const rows = await Promise.all([
      seed({ requestedAt: at }),
      seed({ requestedAt: at }),
      seed({ requestedAt: at }),
    ]);
    const results = await Promise.all(rows.map((r) => confirmShown(r)));
    expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([
      200, 409, 409,
    ]);

    // An override racing an ordinary confirm: the ordinary one either wins
    // first (then the override still succeeds) or is refused; never both
    // ordinary confirms.
    const at2 = new Date("2031-10-11T07:00:00Z");
    const [p, q, r] = await Promise.all([
      seed({ requestedAt: at2 }),
      seed({ requestedAt: at2 }),
      seed({ requestedAt: at2 }),
    ]);
    const raced = await Promise.all([
      confirmShown(p, { override: true }),
      confirmShown(q),
      confirmShown(r),
    ]);
    expect(raced[0]?.status).toBe(200);
    expect(
      raced.slice(1).filter((x) => x.status === 200).length,
    ).toBeLessThanOrEqual(1);
  });
});

describe("Issue #145 / #63: conversation filters and inbox ids", () => {
  it("filters leads and appointments by conversation, tenant-scoped; inbox detail lists the ids", async () => {
    const a = await seed({ leadEmail: `x-${RUN_ID}@x.test` });
    const closed = await db
      .insert(appointmentRequest)
      .values({
        workspaceId: orgA,
        agentId: agentEn.id,
        conversationId: a.conversationId,
        status: "cancelled",
      })
      .returning();
    await seed(); // noise in another conversation

    const list = await json<{
      appointments: { id: string; channel: string }[];
    }>(
      call(ownerA, "GET", `${appts(orgA)}?conversationId=${a.conversationId}`),
      200,
    );
    expect(list.appointments.map((r) => r.id).sort()).toEqual(
      [a.id, closed[0]!.id].sort(),
    );
    expect(list.appointments[0]?.channel).toBe("widget");

    const leads = await json<{
      leads: { id: string; conversationId: string }[];
    }>(
      call(
        ownerA,
        "GET",
        `/api/organizations/${orgA}/leads?conversationId=${a.conversationId}`,
      ),
      200,
    );
    expect(leads.leads).toHaveLength(1);
    expect(leads.leads[0]?.conversationId).toBe(a.conversationId);

    // Another tenant asking for org A's conversation gets nothing.
    const crossAppts = await json<{ appointments: unknown[] }>(
      call(ownerB, "GET", `${appts(orgB)}?conversationId=${a.conversationId}`),
      200,
    );
    expect(crossAppts.appointments).toHaveLength(0);
    const crossLeads = await json<{ leads: unknown[] }>(
      call(
        ownerB,
        "GET",
        `/api/organizations/${orgB}/leads?conversationId=${a.conversationId}`,
      ),
      200,
    );
    expect(crossLeads.leads).toHaveLength(0);
    await json(
      call(ownerA, "GET", `${appts(orgA)}?conversationId=${"x".repeat(200)}`),
      422,
    );

    const { conversation: detail } = await json<{
      conversation: { leadId: string | null; openAppointmentIds: string[] };
    }>(
      call(
        ownerA,
        "GET",
        `/api/organizations/${orgA}/inbox/conversations/${a.conversationId}`,
      ),
      200,
    );
    expect(detail.leadId).toBe(leads.leads[0]?.id);
    expect(detail.openAppointmentIds).toEqual([a.id]);
  });
});

describe("Issue #211: durable email outbox for appointment notices", () => {
  it("a crash between commit and send: the worker sweep sends it once", async () => {
    mail.configured = true;
    const to = `crash-${RUN_ID}@x.test`;
    const a = await seed({ channel: "api", contactEmail: to });
    const n = await crashAfterCommit(a);
    expect(n).toMatchObject({ deliveryStatus: "pending", deliveryAttempts: 0 });
    expect(mail.sent).toHaveLength(0);

    await sweepNoticeEmails({ workspaceId: orgA });
    expect(mail.sent).toEqual([expect.objectContaining({ to, locale: "en" })]);
    expect(await outboxRow(n.id)).toMatchObject({
      deliveryStatus: "sent",
      deliveryAttempts: 1,
      nextAttemptAt: null,
    });

    // Nothing left to send: another sweep sends nothing.
    await sweepNoticeEmails({ workspaceId: orgA });
    expect(mail.sent).toHaveLength(1);
  });

  it("concurrent sweeps and the API's immediate attempt send it once", async () => {
    mail.configured = true;
    mail.delayMs = 150;
    const to = `race-${RUN_ID}@x.test`;
    const a = await seed({ channel: "api", contactEmail: to });
    const n = await crashAfterCommit(a);

    const [one, two, direct] = await Promise.all([
      sweepNoticeEmails({ workspaceId: orgA }),
      sweepNoticeEmails({ workspaceId: orgA }),
      processNextNoticeEmail({ messageId: n.id }),
    ]);
    expect(mail.sent.filter((m) => m.to === to)).toHaveLength(1);
    expect(one.sent + two.sent + (direct ? 1 : 0)).toBe(1);
    expect(await outboxRow(n.id)).toMatchObject({
      deliveryStatus: "sent",
      deliveryAttempts: 1,
    });
  });

  it("a transient database error recording `sent` does not cause a second email", async () => {
    mail.configured = true;
    const to = `record-${RUN_ID}@x.test`;
    const a = await seed({ channel: "api", contactEmail: to });
    const n = await crashAfterCommit(a);
    // The claim writes inside its transaction; the first `db.update` after
    // the send is the `sent` status write.
    const update = vi.spyOn(db, "update").mockImplementationOnce(() => {
      throw new Error("connection reset");
    });
    try {
      expect(await processNextNoticeEmail({ messageId: n.id })).toEqual({
        messageId: n.id,
        result: "sent",
      });
    } finally {
      update.mockRestore();
    }
    expect(mail.sent.filter((m) => m.to === to)).toHaveLength(1);
    expect((await outboxRow(n.id)).deliveryStatus).toBe("sent");
    await db
      .update(message)
      .set({ nextAttemptAt: past() })
      .where(eq(message.id, n.id));
    await sweepNoticeEmails({ workspaceId: orgA });
    expect(mail.sent.filter((m) => m.to === to)).toHaveLength(1);
  });

  it("SMTP failing: retries with growing backoff, then failed and shown to staff", async () => {
    mail.configured = true;
    mail.fail = true;
    const a = await seed({
      channel: "api",
      contactEmail: `down-${RUN_ID}@x.test`,
    });
    const n = await crashAfterCommit(a);

    for (let attempt = 1; attempt <= MAX_EMAIL_ATTEMPTS; attempt += 1) {
      const outcome = await processNextNoticeEmail({ messageId: n.id });
      expect(outcome?.result).toBe(
        attempt < MAX_EMAIL_ATTEMPTS ? "retry" : "failed",
      );
      const row = await outboxRow(n.id);
      expect(row.deliveryAttempts).toBe(attempt);
      if (attempt === MAX_EMAIL_ATTEMPTS) break;
      expect(row.deliveryStatus).toBe("pending");
      // Backing off: the next attempt waits this attempt's backoff.
      const [wait] = await db.execute<{ ms: string }>(
        sql`select extract(epoch from (${message.nextAttemptAt} - (now() at time zone 'utc'))) * 1000 as ms from ${message} where ${message.id} = ${n.id}`,
      );
      const waitMs = Number(wait!.ms);
      expect(waitMs).toBeGreaterThan(noticeEmailBackoffMs(attempt) - 10_000);
      expect(waitMs).toBeLessThanOrEqual(noticeEmailBackoffMs(attempt));
      // Not due yet: nothing is attempted.
      expect(await processNextNoticeEmail({ messageId: n.id })).toBeNull();
      expect((await outboxRow(n.id)).deliveryAttempts).toBe(attempt);
      await db
        .update(message)
        .set({ nextAttemptAt: past() })
        .where(eq(message.id, n.id));
    }
    expect(noticeEmailBackoffMs(2)).toBe(2 * noticeEmailBackoffMs(1));

    const failed = await outboxRow(n.id);
    expect(failed.deliveryStatus).toBe("failed");
    expect(failed.nextAttemptAt).toBeNull();
    expect(failed.metadata?.deliveryError).toMatchObject({
      code: "send_failed",
    });
    expect(mail.sent).toHaveLength(0);

    // Staff see it as not reached (inbox + a repeated action's outcome).
    expect(failed.metadata?.appointmentNotice).toMatchObject({
      outcome: { deliveredTo: null, notReached: "send_failed" },
    });
    mail.fail = false;
    await sweepNoticeEmails({ workspaceId: orgA });
    expect(mail.sent).toHaveLength(0);
  });

  it("a crash during the last attempt: the row fails once its lease ends, nothing is sent", async () => {
    mail.configured = true;
    const a = await seed({
      channel: "api",
      contactEmail: `last-${RUN_ID}@x.test`,
    });
    const n = await crashAfterCommit(a);
    await db
      .update(message)
      .set({ deliveryAttempts: MAX_EMAIL_ATTEMPTS, nextAttemptAt: past() })
      .where(eq(message.id, n.id));
    expect(await processNextNoticeEmail({ messageId: n.id })).toEqual({
      messageId: n.id,
      result: "failed",
    });
    expect((await outboxRow(n.id)).deliveryStatus).toBe("failed");
    expect(mail.sent).toHaveLength(0);
  });

  it("not configured: nothing is queued, and queued rows wait without spending attempts", async () => {
    const a = await seed({
      channel: "api",
      contactEmail: `off-${RUN_ID}@x.test`,
    });
    const r = await json<ActionResponse>(act(a.id, "cancel"), 200);
    expect(r.customerNotice?.notReached).toBe("no_channel");
    expect(await notices(a.conversationId)).toHaveLength(0);

    mail.configured = true;
    const b = await seed({
      channel: "api",
      contactEmail: `wait-${RUN_ID}@x.test`,
    });
    const n = await crashAfterCommit(b);
    mail.configured = false;
    expect(await sweepNoticeEmails({ workspaceId: orgA })).toEqual({
      sent: 0,
      retry: 0,
      failed: 0,
    });
    expect(await outboxRow(n.id)).toMatchObject({
      deliveryStatus: "pending",
      deliveryAttempts: 0,
    });
    await settle(n.id);
  });

  it("a superseded or stale notice is never sent late", async () => {
    mail.configured = true;
    const a = await seed({
      channel: "api",
      contactEmail: `old-${RUN_ID}@x.test`,
    });
    // The confirm notice is stuck; staff then cancel and that email goes out.
    const stuck = await crashAfterCommit(a, "confirm");
    await json(act(a.id, "cancel"), 200);
    expect(mail.sent).toHaveLength(1);
    await sweepNoticeEmails({ workspaceId: orgA });
    expect(mail.sent).toHaveLength(1);
    const superseded = await outboxRow(stuck.id);
    expect(superseded.deliveryStatus).toBe("failed");
    expect(superseded.metadata?.deliveryError).toMatchObject({
      code: "superseded",
    });

    // Cancelled while email was off (so no newer notice row): the stuck
    // confirmation must still never go out.
    const c = await seed({
      channel: "api",
      contactEmail: `off-then-on-${RUN_ID}@x.test`,
    });
    const confirmStuck = await crashAfterCommit(c, "confirm");
    mail.configured = false;
    const cancelled = await json<ActionResponse>(act(c.id, "cancel"), 200);
    expect(cancelled.customerNotice?.notReached).toBe("no_channel");
    mail.configured = true;
    await sweepNoticeEmails({ workspaceId: orgA });
    expect(mail.sent).toHaveLength(1);
    expect(
      (await outboxRow(confirmStuck.id)).metadata?.deliveryError,
    ).toMatchObject({
      code: "superseded",
    });

    const b = await seed({
      channel: "api",
      contactEmail: `stale-${RUN_ID}@x.test`,
    });
    const old = await crashAfterCommit(b);
    await db
      .update(message)
      .set({ createdAt: new Date(Date.now() - EMAIL_MAX_AGE_MS - 60_000) })
      .where(eq(message.id, old.id));
    await sweepNoticeEmails({ workspaceId: orgA });
    expect(mail.sent).toHaveLength(1);
    const stale = await outboxRow(old.id);
    expect(stale.deliveryStatus).toBe("failed");
    expect(stale.metadata?.deliveryError).toMatchObject({
      code: "stale_pending",
    });
  });
});
