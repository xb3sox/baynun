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

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

/**
 * An inbox as a teammate meets it (#1058): one customer waiting longest whose
 * last message is the oldest, one who has just started to wait, and newer
 * conversations with nobody waiting. The first thread has an AI answer with a
 * stored source, one that cites a web page, one with none, and a note.
 */
export const seedInboxQueue = async ({
  workspaceId,
  agentId,
}: {
  workspaceId: string;
  agentId: string;
}) =>
  withSql(async (sql) => {
    const suffix = Math.random().toString(36).slice(2, 10);
    const id = (name: string) => `e2e-${name}-${suffix}`;
    const conversations = [
      { key: "longest", name: "سارة أحمد", status: "waiting", last: 44 },
      { key: "waiting", name: "Omar Khaled", status: "waiting", last: 1 },
      {
        key: "long-name",
        name: "مؤسسة النخبة للتجارة والمقاولات العامة Al Nukhba Trading & General Contracting Est.",
        status: "human_handling",
        last: 3,
      },
      { key: "ai", name: "Lina Haddad", status: "active", last: 0 },
    ] as const;
    for (const { key, name, status, last } of conversations) {
      const phone = key === "longest" ? "+966501234567" : null;
      await sql`
        insert into contact (id, workspace_id, name, phone, channel, updated_at)
        values (${id(`contact-${key}`)}, ${workspaceId}, ${name}, ${phone}, 'widget', now())`;
      await sql`
        insert into conversation (id, workspace_id, agent_id, visitor_id, status,
          channel, handling_mode, contact_id, unread_count, created_at,
          last_message_at, updated_at)
        values (${id(key)}, ${workspaceId}, ${agentId}, ${id(`visitor-${key}`)},
          ${status}, 'widget', ${status === "active" ? "ai" : "human"},
          ${id(`contact-${key}`)}, ${status === "waiting" ? 1 : 0}, ${ago(60)},
          ${ago(last)}, now())`;
    }
    const handoff =
      "Handoff requested: waiting for a teammate. AI replies paused.";
    const web = {
      webSources: [
        { url: "https://example.com/delivery", title: "Delivery areas" },
      ],
    };
    const messages = [
      ["longest", "visitor", "السلام عليكم، كم رسوم التوصيل لجدة؟", 58, null],
      [
        "longest",
        "agent",
        "وعليكم السلام. رسوم التوصيل داخل جدة 25 ريالًا، والتوصيل مجاني للطلبات فوق 200 ريال.",
        57,
        null,
      ],
      ["longest", "visitor", "وهل توصلون للطائف؟", 54, null],
      ["longest", "agent", "نعم، نوصل إلى الطائف خلال يومين.", 53, web],
      ["longest", "visitor", "طلبي رقم 4821 تأخر، وين وصل؟", 49, null],
      ["longest", "agent", "لا أعرف حالة طلبك. أحوّلك لأحد من الفريق.", 48, null],
      ["longest", "system", handoff, 47, null],
      ["longest", "note", "راجعت المستودع: الطلب خرج اليوم.", 45, null],
      ["longest", "visitor", "أنا بانتظاركم، order #4821 please", 44, null],
      ["waiting", "visitor", "Can I change my delivery address?", 7, null],
      ["waiting", "system", handoff, 6, null],
      ["waiting", "visitor", "It is urgent, the driver is on his way", 1, null],
      ["long-name", "visitor", "نحتاج عرض سعر لـ 40 قطعة", 3, null],
      ["ai", "visitor", "What are your opening hours?", 0, null],
    ] as const;
    for (const [index, message] of messages.entries()) {
      const [key, sender, content, minutes, metadata] = message;
      await sql`
        insert into message (id, conversation_id, sender_type, content, metadata, created_at)
        values (${id(`msg-${index}`)}, ${id(key)}, ${sender}, ${content},
          ${metadata ? sql.json(metadata) : null}, ${ago(minutes)})`;
    }
    const sourceId = id("source");
    await sql`
      insert into data_source (id, workspace_id, agent_id, name, type, content_hash, updated_at)
      values (${sourceId}, ${workspaceId}, ${agentId}, 'سياسة التوصيل', 'text', ${sourceId}, now())`;
    await sql`
      insert into document_chunk (id, workspace_id, agent_id, source_id, content, chunk_index, token_count, embedding)
      select ${id("chunk")}, ${workspaceId}, ${agentId}, ${sourceId}, 'رسوم التوصيل', 0, 3,
        array_fill(0.1::real, array[atttypmod])::vector
      from pg_attribute
      where attrelid = 'document_chunk'::regclass and attname = 'embedding'`;
    await sql`
      insert into message_source (id, message_id, chunk_id, quoted_content, similarity_score, citation_index)
      values (${id("cite")}, ${id("msg-1")}, ${id("chunk")},
        'رسوم التوصيل داخل جدة 25 ريالًا. التوصيل مجاني للطلبات فوق 200 ريال.', 0.9, 1)`;
    return {
      longest: id("longest"),
      waiting: id("waiting"),
      longName: id("long-name"),
      ai: id("ai"),
    };
  });

/** A new customer message, as a channel would store it. */
export const seedCustomerMessage = async (
  conversationId: string,
  content: string,
) =>
  withSql(async (sql) => {
    await sql`
      insert into message (id, conversation_id, sender_type, content)
      values (${"e2e-msg-" + Math.random().toString(36).slice(2, 10)},
        ${conversationId}, 'visitor', ${content})`;
    await sql`
      update conversation set last_message_at = now(), unread_count = unread_count + 1
      where id = ${conversationId}`;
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

/** Starter, monthly (`@workspace/billing` config). */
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

/** Saves `model` on every version of the agent, as an older release did. */
export const setAgentModel = async (agentId: string, model: string) =>
  withSql(async (sql) => {
    await sql`
      update agent_version set model_name = ${model}
      where agent_id = ${agentId}`;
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

/** A store's own name, as Arabic pages show it (workspace names are Latin here). */
export const renameWorkspace = async (workspaceId: string, name: string) =>
  withSql(async (sql) => {
    await sql`update organization set name = ${name} where id = ${workspaceId}`;
  });

/** The id of the workspace the auth seed creates. */
export const seedOrganizationId = async () =>
  withSql(async (sql) => {
    const [row] = await sql<{ id: string }[]>`
      select id from organization where slug = 'seed-organization'`;
    if (!row) throw new Error("seed-organization is missing: run db:seed");
    return row.id;
  });

/**
 * A demo link (#580) whose store has been read, as `createDemoBot` writes it:
 * an active agent in the shared demo workspace. That workspace is never
 * deleted, so remove both rows with `removeDemoBot`.
 */
export const seedReadyDemoBot = async () =>
  withSql(async (sql) => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const agentId = `e2e-demo-agent-${suffix}`;
    const sourceId = `e2e-demo-source-${suffix}`;
    const token = `e2e-demo-${crypto.randomUUID()}`;
    const domain = `e2e-${suffix}.test`;
    await sql.begin(async (tx) => {
      await tx`
        insert into agent (id, workspace_id, name, slug, status, branding,
          suggested_prompts, updated_at)
        values (${agentId}, 'baynun_demo', 'متجر التجربة', ${`e2e-demo-${suffix}`},
          'active', ${tx.json({ language: "ar" })},
          ${tx.json(["ما مدة الشحن؟", "كيف أسترجع طلبي؟"])}, now())`;
      await tx`
        insert into agent_version (id, agent_id, version_number, system_prompt,
          refusal_phrase)
        values (${`e2e-demo-version-${suffix}`}, ${agentId}, 1, 'E2E',
          'لا أعرف')`;
      await tx`
        insert into data_source (id, workspace_id, agent_id, type, name,
          status, content_hash, updated_at)
        values (${sourceId}, 'baynun_demo', ${agentId}, 'url', ${domain},
          'ready', ${sourceId}, now())`;
      // Only the claim secret is stored hashed; nothing here claims the demo.
      await tx`
        insert into demo_bot (id, token, claim_token_hash, agent_id, store_url,
          domain, origin, locale, expires_at)
        values (${`e2e-demo-bot-${suffix}`}, ${token}, ${"0".repeat(64)},
          ${agentId}, ${`https://${domain}`}, ${domain}, 'sales', 'ar',
          now() + interval '1 day')`;
    });
    return token;
  });

export const removeDemoBot = async (token: string) =>
  withSql(async (sql) => {
    await sql`
      with removed as (
        delete from demo_bot where token = ${token} returning agent_id
      )
      delete from agent where id in (select agent_id from removed)`;
  });

/** Marks a fresh sign-up as verified, without its email. */
export const verifyUser = async (email: string) =>
  withSql(async (sql) => {
    await sql`update "user" set email_verified = true where email = ${email}`;
  });

export const removeUser = async (email: string) =>
  withSql(async (sql) => {
    await sql`delete from "user" where email = ${email}`;
  });

/** The agreement versions a person accepted (#1031). */
export const agreementAcceptances = async (email: string) =>
  withSql(async (sql) => {
    const rows = await sql<{ version: string }[]>`
      select version from agreement_acceptance
      where user_id = (select id from "user" where email = ${email})`;
    return rows.map(({ version }) => version);
  });

/** As if the current version were new to this person. */
export const forgetAgreement = async (email: string) =>
  withSql(async (sql) => {
    await sql`
      delete from agreement_acceptance
      where user_id = (select id from "user" where email = ${email})`;
  });

/**
 * Waitlist entries in each state, with a long address and store link. The
 * table belongs to no workspace: remove them with `removeWaitlistEntries`.
 */
export const seedWaitlistEntries = async () =>
  withSql(async (sql) => {
    const suffix = Math.random().toString(36).slice(2, 10);
    const states = [
      { key: "confirmed", confirmedAt: new Date(), invitedAt: null },
      { key: "invited", confirmedAt: new Date(), invitedAt: new Date() },
      { key: "pending", confirmedAt: null, invitedAt: null },
    ];
    for (const { key, confirmedAt, invitedAt } of states) {
      await sql`
        insert into waitlist_entry (id, email, store_url, platform, heard_from,
          locale, consented_at, confirmed_at, invited_at)
        values (${`e2e-waitlist-${key}-${suffix}`},
          ${`e2e-${key}-${suffix}@a-long-store-name.test`},
          ${`https://a-long-store-name-${suffix}.test`}, 'salla', 'friend',
          'ar', now(), ${confirmedAt}, ${invitedAt})`;
    }
    return suffix;
  });

export const removeWaitlistEntries = async (suffix: string) =>
  withSql(async (sql) => {
    await sql`delete from waitlist_entry where id like ${`e2e-waitlist-%-${suffix}`}`;
  });
