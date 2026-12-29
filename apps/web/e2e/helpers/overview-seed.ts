import postgres from "postgres";

/**
 * Seeds widget conversations started `daysAgo` UTC days back (one per entry),
 * straight into the database: E2E has no model provider, so the widget cannot
 * create real traffic. Rows go away with the workspace (ON DELETE CASCADE).
 */
export const seedConversations = async ({
  workspaceId,
  agentId,
  daysAgo,
}: {
  workspaceId: string;
  agentId: string;
  daysAgo: number[];
}) => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required to seed E2E data");
  const sql = postgres(url, { max: 1 });
  try {
    await sql`
      insert into conversation (id, workspace_id, agent_id, visitor_id,
        channel, created_at, last_message_at, updated_at)
      select 'e2e-' || md5(random()::text || d.n), ${workspaceId}, ${agentId},
        'e2e-visitor-' || d.n, 'widget',
        date_trunc('day', now() at time zone 'utc') - (d.days || ' days')::interval
          + interval '9 hours',
        now(), now()
      from unnest(${daysAgo}::int[]) with ordinality as d(days, n)`;
  } finally {
    await sql.end();
  }
};

/**
 * Seeds one conversation with an appointment request the agent took, for the
 * same reason. Returns the request's id.
 */
export const seedAppointmentRequest = async ({
  workspaceId,
  agentId,
  service,
  requestedAt,
}: {
  workspaceId: string;
  agentId: string;
  service: string;
  requestedAt: Date;
}) => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required to seed E2E data");
  const sql = postgres(url, { max: 1 });
  const id = `e2e-${crypto.randomUUID()}`;
  try {
    await sql`
      insert into conversation (id, workspace_id, agent_id, visitor_id,
        channel, updated_at)
      values (${id}, ${workspaceId}, ${agentId}, ${id}, 'widget', now())`;
    await sql`
      insert into appointment_request (id, workspace_id, agent_id,
        conversation_id, service, requested_at, updated_at)
      values (${id}, ${workspaceId}, ${agentId}, ${id}, ${service},
        ${requestedAt.toISOString()}, now())`;
    return id;
  } finally {
    await sql.end();
  }
};
