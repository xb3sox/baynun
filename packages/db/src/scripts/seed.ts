import { eq } from "drizzle-orm";

import { logger } from "@workspace/shared/logger";

import {
  agent,
  agentRelease,
  agentVersion,
  member,
  organization,
  user,
} from "../schema";
import { db } from "../server";

async function main() {
  const seedUserId = "seed_user_baynun";
  const seedOrgId = "seed_org_baynun";
  const seedAgentId = "seed_agent_support_baynun";
  const seedVersionId = "seed_agent_version_1_baynun";
  const seedReleaseId = "seed_agent_release_1_baynun";

  // Seeded before the Baynun rename (#271): the old rows hold the seed
  // owner's email, so the new ones cannot be added next to them.
  const [legacy] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, "seed_org_wasil"))
    .limit(1);
  if (legacy) {
    throw new Error(
      "This database was seeded before the rename to baynun-demo. Reset it: docker compose down -v, then pnpm services:setup (see README).",
    );
  }

  await db
    .insert(user)
    .values({
      id: seedUserId,
      name: "Baynun Seed Owner",
      email: "owner@baynun.test",
      emailVerified: true,
    })
    .onConflictDoNothing();

  await db
    .insert(organization)
    .values({
      id: seedOrgId,
      name: "Baynun Demo Workspace",
      slug: "baynun-demo",
      createdAt: new Date(),
    })
    .onConflictDoNothing();

  await db
    .insert(member)
    .values({
      id: "seed_member_baynun",
      organizationId: seedOrgId,
      userId: seedUserId,
      role: "owner",
      createdAt: new Date(),
    })
    .onConflictDoNothing();

  await db
    .insert(agent)
    .values({
      id: seedAgentId,
      workspaceId: seedOrgId,
      name: "Support Guide",
      slug: "support-guide",
      description: "Seeded grounded customer support agent",
      status: "active",
      currentReleaseId: seedReleaseId,
    })
    .onConflictDoNothing();

  await db
    .insert(agentVersion)
    .values({
      id: seedVersionId,
      agentId: seedAgentId,
      versionNumber: 1,
      systemPrompt:
        "You are a concise customer support assistant. Answer strictly from provided context.",
      modelProvider: "openai",
      modelName: "gpt-4o-mini",
      temperature: 0.2,
      maxTokens: 1000,
      refusalPhrase: "I could not verify that from the available sources.",
      createdBy: seedUserId,
    })
    .onConflictDoNothing();

  await db
    .insert(agentRelease)
    .values({
      id: seedReleaseId,
      agentId: seedAgentId,
      versionId: seedVersionId,
      publishedBy: seedUserId,
      changelog: "Initial seed release",
    })
    .onConflictDoNothing();

  logger.info("Database seeded successfully!");
  process.exit(0);
}

main().catch((error: unknown) => {
  logger.error({ error }, "Database seed failed");
  process.exit(1);
});
