import postgres from "postgres";

/**
 * Direct database writes for states no public API can reach in E2E (there is
 * no model provider, so a visitor cannot be escalated through the widget).
 * Uses the same DATABASE_URL the setup migrates; rows go away with the
 * workspace (ON DELETE CASCADE).
 */
export const seedWaitingConversations = async ({
  workspaceId,
  agentId,
  count,
}: {
  workspaceId: string;
  agentId: string;
  count: number;
}) => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required to seed E2E data");
  const sql = postgres(url, { max: 1 });
  try {
    await sql`
      insert into conversation (id, workspace_id, agent_id, visitor_id, status,
        channel, handling_mode, unread_count, updated_at)
      select 'e2e-' || md5(random()::text || g), ${workspaceId}, ${agentId},
        'e2e-visitor-' || g, 'waiting', 'widget', 'human', 1, now()
      from generate_series(1, ${count}::int) g`;
  } finally {
    await sql.end();
  }
};

const withSql = async <T>(
  run: (sql: postgres.Sql) => Promise<T>,
): Promise<T> => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required to seed E2E data");
  const sql = postgres(url, { max: 1 });
  try {
    return await run(sql);
  } finally {
    await sql.end();
  }
};

/**
 * One waiting widget conversation with a named contact and a first customer
 * message, for the inbox thread, contact panel and labels. Returns its id.
 */
export const seedContactConversation = async ({
  workspaceId,
  agentId,
  name,
  phone,
  email,
}: {
  workspaceId: string;
  agentId: string;
  name: string;
  phone: string;
  email: string;
}) =>
  withSql(async (sql) => {
    const suffix = Math.random().toString(36).slice(2, 10);
    const contactId = `e2e-contact-${suffix}`;
    const conversationId = `e2e-conv-${suffix}`;
    await sql`
      insert into contact (id, workspace_id, name, phone, email, channel, updated_at)
      values (${contactId}, ${workspaceId}, ${name}, ${phone}, ${email}, 'widget', now())`;
    await sql`
      insert into conversation (id, workspace_id, agent_id, visitor_id, status,
        channel, handling_mode, contact_id, unread_count, updated_at)
      values (${conversationId}, ${workspaceId}, ${agentId}, ${"e2e-visitor-" + suffix},
        'waiting', 'widget', 'human', ${contactId}, 1, now())`;
    await sql`
      insert into message (id, conversation_id, sender_type, content)
      values (${"e2e-msg-" + suffix}, ${conversationId}, 'visitor',
        'Hello, what are your opening hours?')`;
    return conversationId;
  });

/** The contact `seedContactConversation` wrote with this conversation. */
export const seededContactId = (conversationId: string) =>
  conversationId.replace("e2e-conv-", "e2e-contact-");

/** One workspace notification, as the API would have written it. */
export const seedNotification = async ({
  workspaceId,
  type,
  title,
  body,
  resourceRef,
}: {
  workspaceId: string;
  type: "escalation" | "lead" | "appointment" | "system";
  title: string;
  body?: string;
  resourceRef?: string;
}) =>
  withSql(async (sql) => {
    await sql`
      insert into notification (id, workspace_id, type, title, body, resource_ref)
      values (${"e2e-notif-" + Math.random().toString(36).slice(2, 10)},
        ${workspaceId}, ${type}, ${title}, ${body ?? null}, ${resourceRef ?? null})`;
  });

/** More messages than the export endpoint accepts (it refuses above 5,000). */
export const seedOversizedConversation = async ({
  workspaceId,
  agentId,
}: {
  workspaceId: string;
  agentId: string;
}) =>
  withSql(async (sql) => {
    const suffix = Math.random().toString(36).slice(2, 10);
    const conversationId = `e2e-big-${suffix}`;
    await sql`
      insert into conversation (id, workspace_id, agent_id, visitor_id, status,
        channel, handling_mode, updated_at)
      values (${conversationId}, ${workspaceId}, ${agentId}, ${"e2e-visitor-" + suffix},
        'waiting', 'widget', 'human', now())`;
    await sql`
      insert into message (id, conversation_id, sender_type, content)
      select ${"e2e-big-msg-" + suffix} || '-' || g, ${conversationId}, 'visitor', 'x'
      from generate_series(1, 5001) g`;
    return conversationId;
  });

/**
 * An AI email reply waiting for approval, as the email channel drafts it
 * (E2E has no model provider to write one through the AI turn).
 */
export const seedEmailDraft = async ({
  conversationId,
  channelId,
  to,
  content,
}: {
  conversationId: string;
  channelId: string;
  to: string;
  content: string;
}) =>
  withSql(async (sql) => {
    const id = `e2e-draft-${Math.random().toString(36).slice(2, 10)}`;
    const email = {
      state: "draft",
      channelId,
      to,
      subject: "Re: Opening hours",
      inReplyTo: null,
      references: [],
    };
    await sql`
      insert into message (id, conversation_id, sender_type, content,
        delivery_status, metadata)
      values (${id}, ${conversationId}, 'agent', ${content}, 'pending',
        ${sql.json({ email })})`;
    return id;
  });

/** Starter, monthly (`@workspace/billing` config): the plan gpt-4o needs. */
const PREMIUM_MONTHLY_VARIANT = "starter-month-sar";

/**
 * An open billing-sandbox invoice for one month of Starter, recorded as
 * checkout records one (a `payment_attempt` bound to `sbx_inv_<id>`).
 * Checkout cannot open it itself yet: paid plan checkout is switched off
 * (`PAID_CHECKOUT_ENABLED`). The amount is 149 SAR plus 15% VAT, as checkout
 * would charge. Paying it on the sandbox page runs the real settlement.
 * Returns the invoice id.
 */
export const seedPremiumSandboxInvoice = async (workspaceId: string) =>
  withSql(async (sql) => {
    const attemptId = `e2e-attempt-${Math.random().toString(36).slice(2, 10)}`;
    const invoiceId = `sbx_inv_${attemptId}`;
    await sql`
      insert into payment_attempt (id, provider, reference_id, variant_id,
        amount, currency, interval, provider_invoice_id)
      values (${attemptId}, 'moyasar', ${workspaceId}, ${PREMIUM_MONTHLY_VARIANT},
        17135, 'SAR', 'month', ${invoiceId})`;
    return invoiceId;
  });

/**
 * Ends the workspace's paid plan (its billing customer, with the periods and
 * orders under it): a workspace with an active subscription cannot be
 * deleted, and the customer row is not removed with the workspace.
 */
export const removeBillingCustomer = async (workspaceId: string) =>
  withSql(async (sql) => {
    await sql`delete from customer where reference_id = ${workspaceId}`;
  });

/** The model and credits each Playground reply recorded, oldest first. */
export const playgroundReplyCredits = async (workspaceId: string) =>
  withSql(async (sql) => {
    const rows = await sql<{ model: string | null; credits: number | null }[]>`
      select m.metadata->>'model' as model,
        (m.metadata->>'creditMultiplier')::int as credits
      from message m
      join conversation c on c.id = m.conversation_id
      where c.workspace_id = ${workspaceId} and c.channel = 'playground'
        and m.sender_type = 'agent'
      order by m.created_at, m.id`;
    return rows.map(({ model, credits }) => ({ model, credits }));
  });

/** Synthetic ready sources for the public help reader, removed with the test workspace. */
export const seedHelpArticle = async (
  workspaceId: string,
  agentId: string,
  slug: string,
  title: string,
  body: string,
  published: boolean,
) =>
  withSql(async (sql) => {
    const id = crypto.randomUUID();
    await sql`
      insert into data_source
      (id,workspace_id,agent_id,type,name,status,content_hash,total_chunks,article_body,public_slug,published_at,updated_at)
      values (${id},${workspaceId},${agentId},'text',${title},'ready',${id},1,${body},${slug},${published ? new Date() : null},now())`;
  });
