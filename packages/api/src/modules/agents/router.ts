import { Hono } from "hono";
import * as z from "zod";

import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  sql,
} from "@workspace/db";
import {
  agent,
  AGENT_REPLY_STYLES,
  agentRelease,
  agentTool,
  agentVersion,
  agentWidgetEmbed,
  aiCostEvent,
  allowedDomain,
  conversation,
  dataSource,
  documentChunk,
  label,
  lead,
  message,
  messageAttachment,
  messageFeedback,
  organization,
  unresolvedInquiry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  AGENT_TEMPLATE_IDS,
  AGENT_TONES,
  composeAgentTemplate,
  DEFAULT_AGENT_TONE,
  HttpStatusCode,
} from "@workspace/shared/constants";
import { generateId, HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceVerifiedUserOnWrites,
  enforceMembership,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { agentCountryAccessSchema } from "../abuse/country";
import { extractClientIpFromContext } from "../abuse/rate-limiter";
import {
  assertWorkspaceSpendCap,
  enforceWorkspaceRateLimits,
} from "../abuse/service";
import {
  chatModelsForPlan,
  isChatModelAllowed,
  lockedChatModelsForPlan,
  planDefaultChatModel,
} from "../ai/model-catalog";
import { canonicalChatModelId } from "../ai/model-id";
import { isRetiredChatModel } from "../ai/pricing";
import {
  aiConfig,
  isChatLive,
  isEmbeddingLive,
  resolveChatModel,
} from "../ai/provider";
import { analysisSettingsSchema, ruleLabelIds } from "../analysis/settings";
import {
  extractRequestAuditMeta,
  recordAuditEvent,
  shareEraseGate,
} from "../audit/service";
import {
  assertWorkspaceAgentQuota,
  assertWorkspaceCanHidePoweredBy,
  assertWorkspaceStorageQuota,
  resolveWorkspaceEntitlements,
} from "../billing/entitlements";
import {
  detectCustomerLanguage,
  refusalPhraseFor,
} from "../chat/customer-language";
import { isKnowledgeRefusal } from "../chat/degraded";
import { screenRetrievedChunks } from "../chat/injection-guard";
import { createDefaultModelGateway } from "../chat/model-gateway";
import { buildGroundedSystemPrompt } from "../chat/prompt-builder";
import {
  createGroundingRefusalGuard,
  DEFAULT_REFUSAL_PHRASE,
} from "../chat/refusal-guard";
import { chatRouter } from "../chat/router";
import {
  assertAgentInWorkspace,
  findUnknownPromptVariables,
  interpolatePromptVariables,
} from "../chat/service";
import { evalsRouter } from "../evaluations/router";
import { hasPassingEvalRun } from "../evaluations/scenario-runner";
import { ingestInlineKnowledgeSource } from "../knowledge/indexer";
import { knowledgeRouter } from "../knowledge/router";
import { decodeCreatedCursor, encodeCreatedCursor } from "../leads/service";
import { getLastWidgetConversationAt } from "../overview/service";
import {
  keepContactLinks,
  lockChatContacts,
  readChatContacts,
} from "../privacy/contact-links";
import {
  agentSourcesPrefix,
  pathsWithin,
  purgeStoredObjects,
  sweepStoredObjects,
} from "../privacy/storage";
import { retrieveWorkspaceChunks } from "../retrieval/retrieval-service";
import { toolsRouter } from "../tools/router";
import { isOriginAllowlisted } from "../widget/allowed-origin";
import { agentPreChatFormSchema } from "../widget/pre-chat";
import { mergeBranding } from "./branding";
import { diffAgentConfigs } from "./config-diff";
import {
  agentLanguageSchema,
  detectAgentLanguage,
  getAgentLanguageDefaults,
  loadAgentLanguageCatalog,
  resolveLanguageSwitch,
} from "./defaults";
import { agentFlowsSchema, flowToolReferences, normalizeFlows } from "./flows";
import {
  AGENT_PAGE_LIMIT,
  AGENT_RELEASE_HISTORY_LIMIT,
  AGENT_VERSION_HISTORY_LIMIT,
  MAX_ALLOWED_DOMAINS_PER_AGENT,
} from "./limits";
import {
  agentProceduresSchema,
  findUnavailableProcedureTools,
  normalizeProcedures,
} from "./procedures";
import { AGENT_SLUG_PATTERN, insertAgentWithSlug } from "./slug";

import type { AgentFlow, AgentProcedure } from "@workspace/db/schema";

/** Restore a version (issue #494): all of its configuration, or its flows. */
const restoreVersionSchema = z.object({
  scope: z.enum(["all", "flows"]).default("all"),
});

const listAgentsQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(AGENT_PAGE_LIMIT)
    .default(AGENT_PAGE_LIMIT),
});

const agentSlugSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(AGENT_SLUG_PATTERN, "Slug must be lowercase kebab-case");

const createAgentSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    /** Optional: generated server-side from the name when omitted. */
    slug: agentSlugSchema.optional(),
    /** Picks the default instructions, refusal phrase and suggested questions. */
    language: agentLanguageSchema.optional(),
    description: z.string().trim().max(500).optional(),
    systemPrompt: z.string().trim().min(1).max(10_000).optional(),
    refusalPhrase: z.string().trim().min(1).max(500).optional(),
    /**
     * Industry template (#77): starting instructions and starter questions in
     * the agent's language and tone. Needs `language`; an explicit
     * `systemPrompt` still wins.
     */
    template: z.enum(AGENT_TEMPLATE_IDS).optional(),
    tone: z.enum(AGENT_TONES).optional(),
  })
  .refine((body) => !body.template || body.language, {
    message: "A template needs a language",
    path: ["language"],
  });

/** Kept for callers that create an agent without choosing a language. */
const LEGACY_DEFAULT_SYSTEM_PROMPT =
  "You are a helpful customer support assistant. Answer strictly from verified sources.";
const LEGACY_DEFAULTS = {
  systemPrompt: LEGACY_DEFAULT_SYSTEM_PROMPT,
  refusalPhrase: DEFAULT_REFUSAL_PHRASE,
};

const agentBrandingSchema = z.object({
  primaryColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Must be a 6-digit hex color")
    .optional(),
  // null removes the logo.
  avatarUrl: z
    .string()
    .url()
    .refine((val) => /^https?:\/\//i.test(val), {
      message: "Avatar URL must use http or https",
    })
    .nullable()
    .optional(),
  position: z.enum(["bottom-right", "bottom-left"]).optional(),
  theme: z.enum(["light", "dark", "auto"]).optional(),
  showPoweredBy: z.boolean().optional(),
});

function isValidIanaTimezone(timezone: string): boolean {
  try {
    return (
      Intl.DateTimeFormat("en-US", { timeZone: timezone }).resolvedOptions()
        .timeZone.length > 0
    );
  } catch {
    return false;
  }
}

function parseSlotMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours === 24 && minutes === 0) return 24 * 60;
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }
  return hours * 60 + minutes;
}

function isValidTimeSlot(startTime: string, endTime: string): boolean {
  const startMin = parseSlotMinutes(startTime);
  const endMin = parseSlotMinutes(endTime);
  return startMin !== null && endMin !== null && startMin < endMin;
}

const promptVariablesRecordSchema = z.record(
  z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
  z.string().trim().min(1).max(500),
);

const agentBusinessHoursSchema = z.object({
  enabled: z.boolean(),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .default("UTC")
    .refine((tz) => isValidIanaTimezone(tz), "Invalid IANA timezone"),
  schedule: z
    .array(
      z
        .object({
          dayOfWeek: z.number().int().min(0).max(6),
          startTime: z.string().regex(/^\d{2}:\d{2}$/),
          endTime: z.string().regex(/^\d{2}:\d{2}$/),
        })
        .refine(
          (slot) => isValidTimeSlot(slot.startTime, slot.endTime),
          "startTime must be valid HH:MM before endTime",
        ),
    )
    .max(21),
  outOfHoursMessage: z.string().trim().max(500).optional(),
});

const updateAgentSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).optional(),
  systemPrompt: z.string().trim().min(1).max(10_000).optional(),
  /** Stored canonical: `openai:gpt-4o` as `gpt-4o` (issue #534). */
  modelName: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .transform(canonicalChatModelId)
    .optional(),
  temperature: z.number().min(0).max(2).optional(),
  refusalPhrase: z.string().trim().min(1).max(500).optional(),
  /** How Arabic replies are written (issue #101); saved on a new version. */
  replyStyle: z.enum(AGENT_REPLY_STYLES).optional(),
  /**
   * Procedures (issue #476): the whole list, saved on a new version (so
   * publishing makes them live). Step tools must be enabled agent tools.
   */
  procedures: agentProceduresSchema.optional(),
  /**
   * Flows (issue #494): the whole list, saved on a new version (so
   * publishing makes them live). HTTP nodes must name enabled actions.
   */
  flows: agentFlowsSchema.optional(),
  branding: agentBrandingSchema.optional(),
  suggestedPrompts: z
    .array(z.string().trim().min(1).max(160))
    .max(6)
    .optional(),
  businessHours: agentBusinessHoursSchema.optional(),
  promptVariables: promptVariablesRecordSchema.optional(),
  visionEnabled: z.boolean().optional(),
  /** Suggested follow-up replies after each AI answer (issue #101). */
  followUpSuggestions: z.boolean().optional(),
  /** One clarifying question for an unclear message (issue #622). */
  clarifyingQuestions: z.boolean().optional(),
  preChatForm: agentPreChatFormSchema.optional(),
  /** Widget access by visitor country (issue #515). */
  countryAccess: agentCountryAccessSchema.optional(),
  /** Custom analysis fields, triage rules, sentiment handoff (issue #477). */
  analysisSettings: analysisSettingsSchema.optional(),
  /**
   * Switches the agent's language: instructions, refusal phrase and suggested
   * questions not given in the same request reset to that language's defaults.
   */
  language: agentLanguageSchema.optional(),
  /**
   * Apply `name` only while the saved name still equals this value (the
   * create flow's automatic rename must not overwrite a user's rename).
   */
  ifNameEquals: z.string().trim().min(1).max(100).optional(),
});

/** The off switch: paused, customers' messages wait for the team. */
const agentStatusSchema = z.object({ status: z.enum(["active", "paused"]) });

const onboardingWizardSchema = z.object({
  name: z.string().trim().min(1).max(100),
  slug: agentSlugSchema.optional(),
  description: z.string().trim().max(500).optional(),
  systemPrompt: z.string().trim().min(1).max(10_000).optional(),
  promptVariables: promptVariablesRecordSchema.optional(),
  sourceName: z.string().trim().min(1).max(200),
  sourceContent: z.string().trim().min(1).max(500_000),
  testQuestion: z.string().trim().min(1).max(500),
});

const resolveInquiryQaSchema = z.object({
  answer: z.string().trim().min(1).max(7500),
  question: z.string().trim().min(1).max(500).optional(),
});

const addAllowedDomainSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(253)
    .regex(
      /^(localhost(:[0-9]{1,5})?|(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:[0-9]{1,5})?)$/,
      "Must be a valid domain (e.g. app.example.com or *.example.com)",
    ),
});

const publishReleaseSchema = z.object({
  expectedReleaseId: z.string().min(1).max(128).nullable().optional(),
  expectedVersionId: z.string().min(1).max(128).optional(),
  changelog: z.string().trim().max(500).optional(),
  runRegressionGate: z.boolean().optional(),
  evaluationSamples: z
    .array(
      z.object({
        question: z.string().trim().min(1).max(500),
        expectedSubstring: z.string().trim().min(1).max(500).optional(),
      }),
    )
    .max(25)
    .optional(),
});

/** Triage rules may only add this workspace's labels (issue #477). */
async function assertWorkspaceLabels(workspaceId: string, labelIds: string[]) {
  if (labelIds.length === 0) return;
  const found = await db
    .select({ id: label.id })
    .from(label)
    .where(
      and(eq(label.workspaceId, workspaceId), inArray(label.id, labelIds)),
    );
  if (found.length !== labelIds.length) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "agent.analysis_unknown_label",
      message: "A triage rule adds a label this workspace does not have",
    });
  }
}

export const agentsRouter = new Hono()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get(
    "/",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    validate("query", listAgentsQuerySchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const { cursor: rawCursor, limit } = c.req.valid("query");
      const cursor = rawCursor ? decodeCreatedCursor(rawCursor) : undefined;
      const rows = await db
        .select({
          ...getTableColumns(agent),
          cursorAt: sql<string>`${agent.createdAt}::text`,
        })
        .from(agent)
        .where(
          and(
            eq(agent.workspaceId, workspaceId),
            cursor
              ? sql`(${agent.createdAt}, ${agent.id}) < (${cursor.at}::timestamp, ${cursor.id})`
              : undefined,
          ),
        )
        .orderBy(desc(agent.createdAt), desc(agent.id))
        .limit(limit + 1);

      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return c.json({
        agents: page.map(({ cursorAt: _cursorAt, ...row }) => row),
        nextCursor:
          rows.length > limit && last
            ? encodeCreatedCursor({ at: last.cursorAt, id: last.id })
            : null,
      });
    },
  )
  // The model picker (issue #102): the curated models the plan may pick.
  .get(
    "/models",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const { plan } = await resolveWorkspaceEntitlements(workspaceId);
      return c.json({
        plan,
        models: chatModelsForPlan(plan),
        // Issue #416: shown locked, and what answers an off-plan stored model.
        lockedModels: lockedChatModelsForPlan(plan),
        defaultModel: planDefaultChatModel(plan),
      });
    },
  )
  .post(
    "/",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["create"] },
      })(c, next),
    validate("json", createAgentSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      await assertWorkspaceAgentQuota(workspaceId);

      const languageDefaults = body.language
        ? await getAgentLanguageDefaults(body.language)
        : null;
      const defaults =
        languageDefaults && body.template && body.language
          ? {
              ...languageDefaults,
              ...composeAgentTemplate(
                body.template,
                body.tone ?? DEFAULT_AGENT_TONE,
                body.language,
              ),
            }
          : languageDefaults;

      const { created, v1 } = await insertAgentWithSlug(body, (slug) =>
        db.transaction(async (tx) => {
          const agentId = generateId();
          const [createdAgent] = await tx
            .insert(agent)
            .values({
              id: agentId,
              workspaceId,
              name: body.name,
              slug,
              description: body.description,
              status: "draft",
              suggestedPrompts: defaults?.suggestedPrompts,
              branding: body.language ? { language: body.language } : undefined,
            })
            .returning();

          const [firstVersion] = await tx
            .insert(agentVersion)
            .values({
              agentId,
              versionNumber: 1,
              systemPrompt:
                body.systemPrompt ??
                defaults?.systemPrompt ??
                LEGACY_DEFAULT_SYSTEM_PROMPT,
              refusalPhrase:
                body.refusalPhrase ??
                defaults?.refusalPhrase ??
                DEFAULT_REFUSAL_PHRASE,
              modelName: aiConfig.chatModel,
              createdBy: userId,
            })
            .returning();

          return { created: createdAgent, v1: firstVersion };
        }),
      );

      return c.json({ agent: created, version: v1 }, 201);
    },
  )
  .post(
    "/onboarding",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["create"], knowledge: ["create"] },
      })(c, next),
    validate("json", onboardingWizardSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");
      const start = Date.now();

      const effectiveSystemPrompt =
        body.systemPrompt ?? LEGACY_DEFAULT_SYSTEM_PROMPT;

      const unknownVariables = findUnknownPromptVariables(
        effectiveSystemPrompt,
        body.promptVariables,
      );
      if (unknownVariables.length > 0) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "agent.unknown_prompt_variable",
          message: `Unknown prompt variables: ${unknownVariables.join(", ")}`,
        });
      }

      await assertWorkspaceAgentQuota(workspaceId);
      await assertWorkspaceStorageQuota(
        workspaceId,
        Buffer.byteLength(body.sourceContent, "utf8"),
      );

      await enforceWorkspaceRateLimits({
        workspaceId,
        clientIp: extractClientIpFromContext(c),
        sessionKey: `user:${userId}`,
      });
      await assertWorkspaceSpendCap({
        workspaceId,
        agentId: "onboarding",
        channel: "playground",
      });

      const { createdAgent, firstVersion } = await insertAgentWithSlug(
        body,
        (slug) =>
          db.transaction(async (tx) => {
            const agentId = generateId();
            const [insertedAgent] = await tx
              .insert(agent)
              .values({
                id: agentId,
                workspaceId,
                name: body.name,
                slug,
                description: body.description,
                status: "draft",
                promptVariables: body.promptVariables,
              })
              .returning();

            const [insertedVersion] = await tx
              .insert(agentVersion)
              .values({
                agentId,
                versionNumber: 1,
                systemPrompt: effectiveSystemPrompt,
                refusalPhrase: DEFAULT_REFUSAL_PHRASE,
                modelName: aiConfig.chatModel,
                createdBy: userId,
              })
              .returning();

            return {
              createdAgent: insertedAgent,
              firstVersion: insertedVersion,
            };
          }),
      );

      if (!createdAgent || !firstVersion) {
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "error.general",
          message: "Failed to initialize onboarding agent",
        });
      }

      let sourceId = "";
      let ingestion: Awaited<
        ReturnType<typeof ingestInlineKnowledgeSource>
      >["outcome"];
      let retrievedChunksCount = 0;
      let grounded = false;
      let testAnswer = "";
      let costMetrics: {
        promptTokens: number;
        completionTokens: number;
        estimatedCostUsd: number;
      } | null = null;

      try {
        const ingested = await ingestInlineKnowledgeSource({
          workspaceId,
          agentId: createdAgent.id,
          type: "text",
          name: body.sourceName,
          contentType: "text/plain",
          content: body.sourceContent,
          deleteOnFailure: true,
        });
        sourceId = ingested.sourceId;
        ingestion = ingested.outcome;

        if (ingestion.status !== "ready") {
          throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
            code: "knowledge.ingestion_failed",
            message:
              ingestion.errorMessage ??
              "Failed to ingest onboarding knowledge source",
          });
        }

        const retrieved = await retrieveWorkspaceChunks({
          workspaceId,
          agentId: createdAgent.id,
          query: body.testQuestion,
        });
        // As the chat (#606): injected source lines never reach the model.
        const retrieval = {
          ...retrieved,
          chunks: screenRetrievedChunks(retrieved.chunks),
        };
        retrievedChunksCount = retrieval.chunks.length;

        const refusal = createGroundingRefusalGuard().evaluate({
          query: body.testQuestion,
          chunks: retrieval.chunks,
          refusalPhrase: await refusalPhraseFor(
            detectCustomerLanguage(body.testQuestion),
            firstVersion.refusalPhrase,
          ),
        });

        grounded = !refusal.shouldRefuse && retrieval.chunks.length > 0;

        if (refusal.shouldRefuse) {
          testAnswer = refusal.refusalText;
        } else {
          const [orgRow] = await db
            .select({ name: organization.name })
            .from(organization)
            .where(eq(organization.id, workspaceId))
            .limit(1);

          const customVars = Object.fromEntries(
            Object.entries(body.promptVariables ?? {}).filter(
              ([, val]) => val.trim().length > 0,
            ),
          );

          const interpolatedPrompt = interpolatePromptVariables(
            firstVersion.systemPrompt,
            {
              ...customVars,
              company_name: orgRow?.name ?? "our company",
            },
          );

          const stream = await createDefaultModelGateway().streamText({
            workspaceId,
            agentId: createdAgent.id,
            model: resolveChatModel(firstVersion.modelName),
            temperature: firstVersion.temperature,
            maxTokens: firstVersion.maxTokens,
            systemInstructions: buildGroundedSystemPrompt({
              baseInstructions: interpolatedPrompt,
              refusalPhrase: firstVersion.refusalPhrase,
              chunks: retrieval.chunks,
              replyStyle: firstVersion.replyStyle,
            }),
            messages: [{ role: "user", content: body.testQuestion }],
          });

          for await (const chunk of stream.textStream) {
            testAnswer += chunk;
          }
          const metrics = await stream.getMetrics();
          costMetrics = {
            promptTokens: metrics.promptTokens,
            completionTokens: metrics.completionTokens,
            estimatedCostUsd: metrics.estimatedCostUsd,
          };
        }
      } catch (error) {
        await db.delete(agent).where(eq(agent.id, createdAgent.id));
        throw error;
      }

      const timeToFirstAnswerMs = Math.max(1, Date.now() - start);

      await db.transaction(async (tx) => {
        if (costMetrics) {
          await tx.insert(aiCostEvent).values({
            workspaceId,
            agentId: createdAgent.id,
            model: resolveChatModel(firstVersion.modelName),
            promptTokens: costMetrics.promptTokens,
            completionTokens: costMetrics.completionTokens,
            estimatedCostUsd: String(costMetrics.estimatedCostUsd),
          });
        }

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "agent.onboarding_completed",
            resourceType: "agent",
            resourceId: createdAgent.id,
            ...extractRequestAuditMeta(c),
            diff: {
              sourceId,
              totalChunks: ingestion.totalChunks,
              timeToFirstAnswerMs,
            },
          },
          tx,
        );
      });

      return c.json(
        {
          agent: createdAgent,
          version: firstVersion,
          ingestion,
          testTurn: {
            question: body.testQuestion,
            answer: testAnswer,
            retrievedChunks: retrievedChunksCount,
            grounded,
          },
          timeToFirstAnswerMs,
        },
        201,
      );
    },
  )
  .get(
    "/:agentId",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";

      const [found] = await db
        .select()
        .from(agent)
        .where(and(eq(agent.id, agentId), eq(agent.workspaceId, workspaceId)))
        .limit(1);

      if (!found) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Agent not found",
        });
      }

      // Only two versions are needed, each read by itself, and the release
      // history is its newest page (issue #44): nothing here grows unbounded.
      const [[latest], [released], releases] = await Promise.all([
        db
          .select()
          .from(agentVersion)
          .where(eq(agentVersion.agentId, found.id))
          .orderBy(desc(agentVersion.versionNumber))
          .limit(1),
        // The version chat answers with (as `resolveActiveVersion`): the
        // current release's, else the latest. Edits stay drafts until
        // released.
        found.currentReleaseId
          ? db
              .select({ version: agentVersion })
              .from(agentRelease)
              .innerJoin(
                agentVersion,
                eq(agentVersion.id, agentRelease.versionId),
              )
              .where(
                and(
                  eq(agentRelease.id, found.currentReleaseId),
                  eq(agentRelease.agentId, found.id),
                  eq(agentVersion.agentId, found.id),
                ),
              )
              .limit(1)
          : [],
        db
          .select()
          .from(agentRelease)
          .where(eq(agentRelease.agentId, found.id))
          .orderBy(desc(agentRelease.publishedAt), desc(agentRelease.id))
          .limit(AGENT_RELEASE_HISTORY_LIMIT),
      ]);

      const latestVersion = latest ?? null;
      return c.json({
        agent: found,
        latestVersion,
        activeModelName:
          released?.version.modelName ?? latestVersion?.modelName ?? null,
        // Return field names only. The review never needs a second prompt payload.
        publishedVersionNumber: released?.version.versionNumber ?? null,
        changedFields:
          released && latestVersion
            ? diffAgentConfigs(released.version, latestVersion).map(
                ({ field }) => field,
              )
            : [],
        releases,
        language:
          found.branding?.language ??
          detectAgentLanguage(await loadAgentLanguageCatalog(LEGACY_DEFAULTS), {
            systemPrompt: latestVersion?.systemPrompt ?? null,
            refusalPhrase: latestVersion?.refusalPhrase ?? null,
            suggestedPrompts: found.suggestedPrompts,
          }),
        // Without a provider the chat runs its offline fallback (dev/test)
        // or refuses (production); the preview says which.
        modelConfigured: isChatLive(),
        modelMode: aiConfig.chatProvider,
      });
    },
  )
  .patch(
    "/:agentId",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["update"] },
      })(c, next),
    validate("json", updateAgentSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const userId = c.var.user.id;
      const input = c.req.valid("json");

      const found = await assertAgentInWorkspace(workspaceId, agentId);
      // Only a model change is checked: re-sending the current model with
      // another edit is never refused (issue #102).
      if (
        input.modelName !== undefined &&
        input.modelName !== (await latestAgentModelName(found.id))
      ) {
        const { plan } = await resolveWorkspaceEntitlements(workspaceId);
        if (!isChatModelAllowed(input.modelName, plan)) {
          throw new HttpException(HttpStatusCode.FORBIDDEN, {
            code: "agent.model_not_in_plan",
            message: "This model is not available on the workspace plan",
          });
        }
      }
      if (input.branding?.showPoweredBy === false) {
        await assertWorkspaceCanHidePoweredBy(workspaceId);
      }
      if (input.analysisSettings) {
        await assertWorkspaceLabels(
          workspaceId,
          ruleLabelIds(input.analysisSettings),
        );
      }
      const procedures = input.procedures
        ? normalizeProcedures(input.procedures)
        : undefined;
      const flows = input.flows ? normalizeFlows(input.flows) : undefined;
      if (procedures || flows) {
        await assertStepToolsEnabled(workspaceId, found.id, {
          procedures,
          flows,
        });
      }
      const languageCatalog = input.language
        ? await loadAgentLanguageCatalog(LEGACY_DEFAULTS)
        : null;
      const body = input;

      if (body.promptVariables !== undefined && found.currentReleaseId) {
        const [liveRelease] = await db
          .select({ versionId: agentRelease.versionId })
          .from(agentRelease)
          .where(
            and(
              eq(agentRelease.id, found.currentReleaseId),
              eq(agentRelease.agentId, found.id),
            ),
          )
          .limit(1);
        if (liveRelease) {
          const [liveVersion] = await db
            .select({ systemPrompt: agentVersion.systemPrompt })
            .from(agentVersion)
            .where(eq(agentVersion.id, liveRelease.versionId))
            .limit(1);
          if (liveVersion) {
            const missingLiveVars = findUnknownPromptVariables(
              liveVersion.systemPrompt,
              body.promptVariables,
            );
            if (missingLiveVars.length > 0) {
              throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
                code: "agent.unknown_prompt_variable",
                message: `Cannot remove prompt variables still required by the active release: ${missingLiveVars.join(", ")}`,
              });
            }
          }
        }
      }

      const { updated, newVersion } = await db.transaction(async (tx) => {
        // Serialise PATCHes per agent so a language switch classifies the
        // same instructions and questions it then overwrites.
        const [locked] = await tx
          .select()
          .from(agent)
          .where(eq(agent.id, found.id))
          .for("update");
        if (locked && languageCatalog && input.language) {
          const [current] = await tx
            .select({
              systemPrompt: agentVersion.systemPrompt,
              refusalPhrase: agentVersion.refusalPhrase,
            })
            .from(agentVersion)
            .where(eq(agentVersion.agentId, found.id))
            .orderBy(desc(agentVersion.versionNumber))
            .limit(1);
          const languagePatch = resolveLanguageSwitch(
            languageCatalog,
            input.language,
            {
              systemPrompt: current?.systemPrompt ?? null,
              refusalPhrase: current?.refusalPhrase ?? null,
              suggestedPrompts: locked.suggestedPrompts,
            },
          );
          body.systemPrompt ??= languagePatch.systemPrompt;
          body.refusalPhrase ??= languagePatch.refusalPhrase;
          body.suggestedPrompts ??= languagePatch.suggestedPrompts;
        }

        const base = locked ?? found;
        const [updatedAgent] = await tx
          .update(agent)
          .set({
            name:
              body.name !== undefined &&
              (input.ifNameEquals === undefined ||
                input.ifNameEquals === base.name)
                ? body.name
                : base.name,
            description:
              body.description !== undefined
                ? body.description
                : base.description,
            branding:
              body.branding !== undefined || input.language
                ? mergeBranding(base.branding, body.branding, input.language)
                : base.branding,
            suggestedPrompts:
              body.suggestedPrompts !== undefined
                ? body.suggestedPrompts
                : base.suggestedPrompts,
            businessHours:
              body.businessHours !== undefined
                ? body.businessHours
                : base.businessHours,
            promptVariables:
              body.promptVariables !== undefined
                ? body.promptVariables
                : base.promptVariables,
            visionEnabled:
              body.visionEnabled !== undefined
                ? body.visionEnabled
                : base.visionEnabled,
            followUpSuggestions:
              body.followUpSuggestions !== undefined
                ? body.followUpSuggestions
                : base.followUpSuggestions,
            clarifyingQuestions:
              body.clarifyingQuestions !== undefined
                ? body.clarifyingQuestions
                : base.clarifyingQuestions,
            preChatForm:
              body.preChatForm !== undefined
                ? body.preChatForm
                : base.preChatForm,
            countryAccess:
              body.countryAccess !== undefined
                ? body.countryAccess
                : base.countryAccess,
            analysisSettings:
              body.analysisSettings !== undefined
                ? body.analysisSettings
                : base.analysisSettings,
          })
          .where(eq(agent.id, found.id))
          .returning();

        let createdVersion = null;
        if (
          body.systemPrompt !== undefined ||
          body.modelName !== undefined ||
          body.temperature !== undefined ||
          body.refusalPhrase !== undefined ||
          body.replyStyle !== undefined ||
          procedures !== undefined ||
          flows !== undefined
        ) {
          const [latest] = await tx
            .select()
            .from(agentVersion)
            .where(eq(agentVersion.agentId, found.id))
            .orderBy(desc(agentVersion.versionNumber))
            .limit(1);

          const [createdVer] = await tx
            .insert(agentVersion)
            .values({
              agentId: found.id,
              versionNumber: (latest?.versionNumber ?? 0) + 1,
              systemPrompt:
                body.systemPrompt ??
                latest?.systemPrompt ??
                "You are a helpful support assistant.",
              modelName:
                body.modelName ?? latest?.modelName ?? aiConfig.chatModel,
              temperature: body.temperature ?? latest?.temperature ?? 0.2,
              refusalPhrase:
                body.refusalPhrase ??
                latest?.refusalPhrase ??
                DEFAULT_REFUSAL_PHRASE,
              replyStyle: body.replyStyle ?? latest?.replyStyle ?? "mirror",
              // Carried forward by every other edit, replaced by this one.
              procedures: procedures ?? latest?.procedures ?? [],
              flows: flows ?? latest?.flows ?? [],
              createdBy: userId,
            })
            .returning();
          createdVersion = createdVer ?? null;
        }

        return { updated: updatedAgent, newVersion: createdVersion };
      });

      return c.json({ agent: updated, version: newVersion });
    },
  )
  .put(
    "/:agentId/status",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["update"] },
      })(c, next),
    validate("json", agentStatusSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const { status } = c.req.valid("json");
      const found = await assertAgentInWorkspace(
        workspaceId,
        c.req.param("agentId") ?? "",
      );

      await db.transaction(async (tx) => {
        const [current] = await tx
          .select({ status: agent.status })
          .from(agent)
          .where(
            and(eq(agent.id, found.id), eq(agent.workspaceId, workspaceId)),
          )
          .for("no key update");
        if (current?.status === status) return;
        // A draft goes live by publishing it, and an archived one stays off.
        if (current?.status !== (status === "paused" ? "active" : "paused")) {
          throw new HttpException(HttpStatusCode.CONFLICT, {
            code: "agent.not_published",
            message: "Only a published agent can be paused or turned on",
          });
        }
        await tx.update(agent).set({ status }).where(eq(agent.id, found.id));
        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: c.var.user.id,
            action: status === "paused" ? "agent.pause" : "agent.resume",
            resourceType: "agent",
            resourceId: found.id,
            ...extractRequestAuditMeta(c),
            diff: { status },
          },
          tx,
        );
      });

      return c.json({ status });
    },
  )
  .post(
    "/:agentId/releases",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["publish"] },
      })(c, next),
    validate("json", publishReleaseSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const [latestVersion] = await db
        .select()
        .from(agentVersion)
        .where(eq(agentVersion.agentId, found.id))
        .orderBy(desc(agentVersion.versionNumber))
        .limit(1);

      if (!latestVersion) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "agent.no_version",
          message: "Create an agent version before publishing",
        });
      }

      // Pin publication to the version the owner actually reviewed.
      if (
        (body.expectedVersionId &&
          body.expectedVersionId !== latestVersion.id) ||
        (body.expectedReleaseId !== undefined &&
          body.expectedReleaseId !== found.currentReleaseId)
      ) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "agent.version_changed",
          message: "Review the latest version before publishing",
        });
      }

      const unknownVariables = findUnknownPromptVariables(
        latestVersion.systemPrompt,
        found.promptVariables,
      );
      if (unknownVariables.length > 0) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "agent.unknown_prompt_variable",
          message: `Unknown prompt variables: ${unknownVariables.join(", ")}`,
        });
      }

      // Owner setting (issue #511): the version must have passed its latest
      // simulated-customer run before it goes live.
      if (
        found.blockPublishOnFailedEval &&
        !(await hasPassingEvalRun(found.id, latestVersion.id))
      ) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "agent.eval_gate_failed",
          message:
            "Publishing needs a passing simulated-customer test run on the latest version",
        });
      }

      let prevVersion: typeof agentVersion.$inferSelect | undefined;
      if (found.currentReleaseId) {
        const [prevRelease] = await db
          .select({ versionId: agentRelease.versionId })
          .from(agentRelease)
          .where(
            and(
              eq(agentRelease.id, found.currentReleaseId),
              eq(agentRelease.agentId, found.id),
            ),
          )
          .limit(1);
        if (prevRelease) {
          const [matchedPrevVersion] = await db
            .select()
            .from(agentVersion)
            .where(eq(agentVersion.id, prevRelease.versionId))
            .limit(1);
          prevVersion = matchedPrevVersion;
        }
      }

      const diff = {
        previousVersionNumber: prevVersion?.versionNumber ?? null,
        currentVersionNumber: latestVersion.versionNumber,
        systemPromptChanged: prevVersion
          ? prevVersion.systemPrompt !== latestVersion.systemPrompt
          : true,
        modelChanged: prevVersion
          ? prevVersion.modelName !== latestVersion.modelName
          : false,
        temperatureChanged: prevVersion
          ? prevVersion.temperature !== latestVersion.temperature
          : false,
        refusalPhraseChanged: prevVersion
          ? prevVersion.refusalPhrase !== latestVersion.refusalPhrase
          : false,
        proceduresChanged: prevVersion
          ? diffAgentConfigs(prevVersion, latestVersion, ["procedures"])
              .length > 0
          : latestVersion.procedures.length > 0,
        flowsChanged: prevVersion
          ? diffAgentConfigs(prevVersion, latestVersion, ["flows"]).length > 0
          : latestVersion.flows.length > 0,
      };

      const samples = body.evaluationSamples ?? [];
      const gateExecuted =
        Boolean(body.runRegressionGate) || samples.length > 0;
      let groundingScore: number | null = null;

      if (samples.length > 0) {
        if (isEmbeddingLive()) {
          await assertWorkspaceSpendCap({
            workspaceId,
            agentId: found.id,
            channel: "release_regression",
          });
        }
        let passedCount = 0;
        const refusalGuard = createGroundingRefusalGuard();
        for (const sample of samples) {
          const retrieved = await retrieveWorkspaceChunks({
            workspaceId,
            agentId: found.id,
            query: sample.question,
          });
          // Grounded on what the chat would show the model (#606).
          const retrieval = {
            ...retrieved,
            chunks: screenRetrievedChunks(retrieved.chunks),
          };
          const refusal = refusalGuard.evaluate({
            query: sample.question,
            chunks: retrieval.chunks,
            refusalPhrase: latestVersion.refusalPhrase,
          });
          const hasChunks =
            !refusal.shouldRefuse && retrieval.chunks.length > 0;
          const expectedLower = sample.expectedSubstring?.toLowerCase();
          const matchesExpected = expectedLower
            ? retrieval.chunks.some((chunk) =>
                chunk.content.toLowerCase().includes(expectedLower),
              )
            : true;
          if (hasChunks && matchesExpected) {
            passedCount += 1;
          }
        }
        groundingScore = Number((passedCount / samples.length).toFixed(4));
      } else if (body.runRegressionGate) {
        const [hasChunk] = await db
          .select({ id: documentChunk.id })
          .from(documentChunk)
          .innerJoin(dataSource, eq(dataSource.id, documentChunk.sourceId))
          .where(
            and(
              eq(documentChunk.workspaceId, workspaceId),
              eq(documentChunk.agentId, found.id),
              eq(dataSource.status, "ready"),
            ),
          )
          .limit(1);
        groundingScore = hasChunk ? 1 : 0;
      }

      if (gateExecuted && (groundingScore ?? 0) < 0.95) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "agent.regression_gate_failed",
          message: `Regression gate failed: grounding score ${groundingScore ?? 0} is below 0.95 threshold`,
        });
      }

      const release = await db.transaction(async (tx) => {
        const [createdRelease] = await tx
          .insert(agentRelease)
          .values({
            agentId: found.id,
            versionId: latestVersion.id,
            publishedBy: userId,
            changelog: body.changelog,
          })
          .returning();

        if (!createdRelease) {
          throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
            code: "error.general",
            message: "Failed to publish release",
          });
        }

        await tx
          .update(agent)
          .set({ currentReleaseId: createdRelease.id, status: "active" })
          .where(eq(agent.id, found.id));

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "agent.publish",
            resourceType: "agent",
            resourceId: found.id,
            ...extractRequestAuditMeta(c),
            diff: {
              releaseId: createdRelease.id,
              versionId: latestVersion.id,
              diff,
              groundingScore,
            },
          },
          tx,
        );

        return createdRelease;
      });

      return c.json(
        {
          release,
          diff,
          evaluation: gateExecuted
            ? {
                executed: true,
                groundingScore,
                threshold: 0.95,
                passed: true,
              }
            : null,
        },
        201,
      );
    },
  )
  .get(
    "/:agentId/versions",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const [versions, [release]] = await Promise.all([
        db
          .select({
            id: agentVersion.id,
            versionNumber: agentVersion.versionNumber,
            createdAt: agentVersion.createdAt,
            procedures: agentVersion.procedures,
            flows: agentVersion.flows,
          })
          .from(agentVersion)
          .where(eq(agentVersion.agentId, found.id))
          .orderBy(desc(agentVersion.versionNumber))
          .limit(AGENT_VERSION_HISTORY_LIMIT),
        found.currentReleaseId
          ? db
              .select({ versionId: agentRelease.versionId })
              .from(agentRelease)
              .where(
                and(
                  eq(agentRelease.id, found.currentReleaseId),
                  eq(agentRelease.agentId, found.id),
                ),
              )
              .limit(1)
          : [],
      ]);
      // What chat answers with (as `resolveActiveVersion`): the release's
      // version, else the latest.
      const latest = versions[0];
      const liveVersionId = release?.versionId ?? latest?.id ?? null;
      const liveFlows =
        versions.find((v) => v.id === liveVersionId)?.flows ??
        (liveVersionId
          ? (
              await db
                .select({ flows: agentVersion.flows })
                .from(agentVersion)
                .where(
                  and(
                    eq(agentVersion.id, liveVersionId),
                    eq(agentVersion.agentId, found.id),
                  ),
                )
                .limit(1)
            )[0]?.flows
          : undefined) ??
        [];
      return c.json({
        liveVersionId,
        /** The latest version's flows are not live yet: publish them. */
        flowsDraftChanged: latest
          ? diffAgentConfigs({ flows: liveFlows }, latest, ["flows"]).length > 0
          : false,
        versions: versions.map((version) => ({
          id: version.id,
          versionNumber: version.versionNumber,
          createdAt: version.createdAt,
          flowCount: version.flows.length,
          procedureCount: version.procedures.length,
          isLive: version.id === liveVersionId,
        })),
      });
    },
  )
  .post(
    "/:agentId/versions/:versionId/restore",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["update"] },
      })(c, next),
    validate("json", restoreVersionSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const versionId = c.req.param("versionId") ?? "";
      const userId = c.var.user.id;
      const { scope } = c.req.valid("json");
      const found = await assertAgentInWorkspace(workspaceId, agentId);

      // Only this agent's versions: another agent's (or workspace's) id is
      // not found.
      const [target] = await db
        .select()
        .from(agentVersion)
        .where(
          and(
            eq(agentVersion.id, versionId),
            eq(agentVersion.agentId, found.id),
          ),
        )
        .limit(1);
      if (!target) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Agent version not found",
        });
      }
      // A retired model cannot come back: the platform's answers instead.
      const isRetired = isRetiredChatModel(target.modelName);
      if (
        scope === "all" &&
        !isRetired &&
        target.modelName !== (await latestAgentModelName(found.id))
      ) {
        const { plan } = await resolveWorkspaceEntitlements(workspaceId);
        if (!isChatModelAllowed(target.modelName, plan)) {
          throw new HttpException(HttpStatusCode.FORBIDDEN, {
            code: "agent.model_not_in_plan",
            message: "This model is not available on the workspace plan",
          });
        }
      }

      const version = await db.transaction(async (tx) => {
        // Serialised with PATCHes, which number versions the same way.
        await tx
          .select({ id: agent.id })
          .from(agent)
          .where(eq(agent.id, found.id))
          .for("update");
        const [latest] = await tx
          .select()
          .from(agentVersion)
          .where(eq(agentVersion.agentId, found.id))
          .orderBy(desc(agentVersion.versionNumber))
          .limit(1);
        // A new draft version: publishing makes it live, like any edit.
        const base = scope === "flows" && latest ? latest : target;
        const [created] = await tx
          .insert(agentVersion)
          .values({
            agentId: found.id,
            versionNumber: (latest?.versionNumber ?? 0) + 1,
            systemPrompt: base.systemPrompt,
            modelProvider: base.modelProvider,
            modelName:
              scope === "all" && isRetired
                ? aiConfig.chatModel
                : base.modelName,
            temperature: base.temperature,
            maxTokens: base.maxTokens,
            refusalPhrase: base.refusalPhrase,
            replyStyle: base.replyStyle,
            procedures: base.procedures,
            flows: target.flows,
            createdBy: userId,
          })
          .returning();
        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "agent.version_restore",
            resourceType: "agent",
            resourceId: found.id,
            ...extractRequestAuditMeta(c),
            diff: {
              restoredVersionId: target.id,
              restoredVersionNumber: target.versionNumber,
              versionId: created?.id ?? null,
              scope,
            },
          },
          tx,
        );
        return created;
      });

      return c.json({ version }, 201);
    },
  )
  .delete(
    "/:agentId",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["delete"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const userId = c.var.user.id;

      const [existing] = await db
        .select({ id: agent.id })
        .from(agent)
        .where(and(eq(agent.id, agentId), eq(agent.workspaceId, workspaceId)))
        .limit(1);
      if (!existing) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Agent not found",
        });
      }

      // Files first, as in a workspace erase (#997): the rows are the only
      // record of them, so a storage failure keeps the agent for a retry.
      const sourcesPrefix = agentSourcesPrefix(workspaceId, agentId);
      // Chat files and call recordings.
      const attachmentPaths = async (conn: Pick<typeof db, "select">) => {
        const rows = await conn
          .select({ path: messageAttachment.storagePath })
          .from(messageAttachment)
          .where(
            and(
              eq(messageAttachment.workspaceId, workspaceId),
              eq(messageAttachment.agentId, agentId),
            ),
          );
        return pathsWithin(
          rows.map((row) => row.path),
          [`workspaces/${workspaceId}/conversations/`],
        );
      };
      const purged = new Set(await attachmentPaths(db));
      await purgeStoredObjects({
        prefixes: [sourcesPrefix],
        paths: [...purged],
      });

      const { deleted, latePaths } = await db.transaction(async (tx) => {
        // Before any row lock: its chats go with it, as in a contact erase
        // (#1265).
        await shareEraseGate(tx, workspaceId);
        // Holds back new attachments (their foreign key needs this row), so
        // the ones saved during the purge are all known here.
        await tx
          .select({ id: agent.id })
          .from(agent)
          .where(and(eq(agent.id, agentId), eq(agent.workspaceId, workspaceId)))
          .for("update");
        const late = (await attachmentPaths(tx)).filter(
          (path) => !purged.has(path),
        );
        // Webhook events and notifications about its chats stay: they keep
        // whose they are for a contact erase (#1027).
        const itsChats = and(
          eq(conversation.agentId, agentId),
          eq(conversation.workspaceId, workspaceId),
        );
        if (itsChats) {
          await lockChatContacts(tx, itsChats);
          await keepContactLinks(tx, await readChatContacts(tx, itsChats));
        }
        const [removed] = await tx
          .delete(agent)
          .where(and(eq(agent.id, agentId), eq(agent.workspaceId, workspaceId)))
          .returning({ id: agent.id });

        if (!removed) {
          throw new HttpException(HttpStatusCode.NOT_FOUND, {
            code: "error.not_found",
            message: "Agent not found",
          });
        }

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "agent.delete",
            resourceType: "agent",
            resourceId: removed.id,
            ...extractRequestAuditMeta(c),
          },
          tx,
        );

        return { deleted: removed, latePaths: late };
      });

      // Uploads that raced the delete.
      await sweepStoredObjects(
        [sourcesPrefix],
        { workspaceId, agentId },
        latePaths,
      );

      return c.json({ deleted: true, agentId: deleted.id });
    },
  )
  .get(
    "/:agentId/domains",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const domains = await db
        .select()
        .from(allowedDomain)
        .where(eq(allowedDomain.agentId, found.id))
        .orderBy(asc(allowedDomain.createdAt), asc(allowedDomain.id))
        .limit(MAX_ALLOWED_DOMAINS_PER_AGENT);

      return c.json({ domains });
    },
  )
  .get(
    "/:agentId/widget-activity",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const [lastConversationAt, [embed]] = await Promise.all([
        getLastWidgetConversationAt(workspaceId, found.id),
        db
          .select({
            origin: agentWidgetEmbed.origin,
            lastSeenAt: agentWidgetEmbed.lastSeenAt,
          })
          .from(agentWidgetEmbed)
          .where(eq(agentWidgetEmbed.agentId, found.id))
          .limit(1),
      ]);

      return c.json({ lastConversationAt, embed: embed ?? null });
    },
  )
  .post(
    "/:agentId/domains",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["update"] },
      })(c, next),
    validate("json", addAllowedDomainSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const body = c.req.valid("json");
      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const [existing] = await db
        .select()
        .from(allowedDomain)
        .where(
          and(
            eq(allowedDomain.agentId, found.id),
            eq(allowedDomain.domain, body.domain),
          ),
        )
        .limit(1);

      if (existing) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "agent.domain_conflict",
          message: "Domain is already in the allowlist",
        });
      }

      // A soft bound (two concurrent adds may both pass): it keeps the
      // allowlist, and every read of it, small.
      const [{ domainCount } = { domainCount: 0 }] = await db
        .select({ domainCount: sql<number>`count(*)::int` })
        .from(allowedDomain)
        .where(eq(allowedDomain.agentId, found.id));
      if (domainCount >= MAX_ALLOWED_DOMAINS_PER_AGENT) {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "agent.domain_limit_reached",
          message: `Maximum ${MAX_ALLOWED_DOMAINS_PER_AGENT} allowed domains per agent`,
        });
      }

      const [created] = await db
        .insert(allowedDomain)
        .values({
          agentId: found.id,
          domain: body.domain,
        })
        .returning();

      return c.json({ domain: created }, 201);
    },
  )
  .delete(
    "/:agentId/domains/:domainId",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { agent: ["update"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const domainId = c.req.param("domainId") ?? "";
      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const deleted = await db.transaction(async (tx) => {
        const [row] = await tx
          .delete(allowedDomain)
          .where(
            and(
              eq(allowedDomain.id, domainId),
              eq(allowedDomain.agentId, found.id),
            ),
          )
          .returning({ id: allowedDomain.id });
        if (!row) return undefined;

        // Drop the "Live on <origin>" record once its origin is refused.
        const [embed] = await tx
          .select({ origin: agentWidgetEmbed.origin })
          .from(agentWidgetEmbed)
          .where(eq(agentWidgetEmbed.agentId, found.id))
          .limit(1);
        if (embed) {
          const remaining = await tx
            .select({ domain: allowedDomain.domain })
            .from(allowedDomain)
            .where(eq(allowedDomain.agentId, found.id));
          const stillAllowed = isOriginAllowlisted(
            embed.origin,
            remaining.map((entry) => entry.domain),
          );
          if (!stillAllowed) {
            await tx
              .delete(agentWidgetEmbed)
              .where(eq(agentWidgetEmbed.agentId, found.id));
          }
        }
        return row;
      });

      if (!deleted) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Allowed domain not found",
        });
      }

      return c.json({ deleted: true, domainId: deleted.id });
    },
  )
  .get(
    "/:agentId/inquiries",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const statusParam = c.req.query("status");
      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const statusFilter =
        statusParam === "open" ||
        statusParam === "resolved" ||
        statusParam === "dismissed"
          ? statusParam
          : undefined;

      const inquiries = await db
        .select()
        .from(unresolvedInquiry)
        .where(
          statusFilter
            ? and(
                eq(unresolvedInquiry.workspaceId, workspaceId),
                eq(unresolvedInquiry.agentId, found.id),
                eq(unresolvedInquiry.status, statusFilter),
              )
            : and(
                eq(unresolvedInquiry.workspaceId, workspaceId),
                eq(unresolvedInquiry.agentId, found.id),
              ),
        )
        .orderBy(
          desc(unresolvedInquiry.occurrenceCount),
          desc(unresolvedInquiry.lastSeenAt),
        )
        .limit(100);

      return c.json({ inquiries });
    },
  )
  .post(
    "/:agentId/inquiries/:inquiryId/resolve-qa",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["create"] },
      })(c, next),
    validate("json", resolveInquiryQaSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const inquiryId = c.req.param("inquiryId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const [inquiry] = await db
        .select()
        .from(unresolvedInquiry)
        .where(
          and(
            eq(unresolvedInquiry.id, inquiryId),
            eq(unresolvedInquiry.workspaceId, workspaceId),
            eq(unresolvedInquiry.agentId, found.id),
          ),
        )
        .limit(1);

      if (!inquiry) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Unresolved inquiry not found",
        });
      }

      const qaQuestion = body.question ?? inquiry.sampleQuestion;
      const qaPayload = JSON.stringify([
        { question: qaQuestion, answer: body.answer },
      ]);

      const { limits } = await resolveWorkspaceEntitlements(workspaceId);
      await assertWorkspaceStorageQuota(
        workspaceId,
        Buffer.byteLength(qaPayload, "utf8"),
      );

      const { sourceId, outcome: ingestion } =
        await ingestInlineKnowledgeSource({
          workspaceId,
          agentId: found.id,
          sourceId:
            inquiry.status === "resolved" && inquiry.resolvedSourceId
              ? inquiry.resolvedSourceId
              : undefined,
          type: "qa",
          name: `Q&A: ${qaQuestion.slice(0, 80)}`,
          contentType: "application/x-qa+json",
          content: qaPayload,
          extraMetadata: { inquiryId: inquiry.id },
          deleteOnFailure: true,
          maxSourcesLimit: limits.maxSourcesPerAgent,
        });

      if (ingestion.status !== "ready") {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "knowledge.ingestion_failed",
          message:
            ingestion.errorMessage ??
            "Failed to ingest Q&A pair for inquiry resolution",
        });
      }

      const updatedInquiry = await db.transaction(async (tx) => {
        const [savedInquiry] = await tx
          .update(unresolvedInquiry)
          .set({
            status: "resolved",
            resolvedSourceId: sourceId,
          })
          .where(eq(unresolvedInquiry.id, inquiry.id))
          .returning();

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "inquiry.resolved_to_knowledge",
            resourceType: "unresolved_inquiry",
            resourceId: inquiry.id,
            ...extractRequestAuditMeta(c),
            diff: { sourceId },
          },
          tx,
        );

        return savedInquiry;
      });

      return c.json(
        {
          inquiry: updatedInquiry,
          sourceId,
          ingestion,
        },
        201,
      );
    },
  )
  .post(
    "/:agentId/inquiries/:inquiryId/dismiss",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { knowledge: ["create"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const inquiryId = c.req.param("inquiryId") ?? "";
      const userId = c.var.user.id;

      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const dismissed = await db.transaction(async (tx) => {
        const [saved] = await tx
          .update(unresolvedInquiry)
          .set({ status: "dismissed" })
          .where(
            and(
              eq(unresolvedInquiry.id, inquiryId),
              eq(unresolvedInquiry.workspaceId, workspaceId),
              eq(unresolvedInquiry.agentId, found.id),
            ),
          )
          .returning({
            id: unresolvedInquiry.id,
            status: unresolvedInquiry.status,
          });

        if (!saved) return null;

        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: "inquiry.dismissed",
            resourceType: "unresolved_inquiry",
            resourceId: saved.id,
            ...extractRequestAuditMeta(c),
          },
          tx,
        );

        return saved;
      });

      if (!dismissed) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Unresolved inquiry not found",
        });
      }

      return c.json({ inquiry: dismissed });
    },
  )
  .get(
    "/:agentId/analytics",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const found = await assertAgentInWorkspace(workspaceId, agentId);

      const [[convAgg], [msgAgg], [costAgg], [leadAgg], [fbAgg], [openAgg]] =
        await Promise.all([
          db
            .select({
              totalConversations: sql<number>`COUNT(*)::int`,
              escalatedConversations: sql<number>`COUNT(*) FILTER (WHERE ${conversation.status} = 'escalated')::int`,
            })
            .from(conversation)
            .where(
              and(
                eq(conversation.workspaceId, workspaceId),
                eq(conversation.agentId, found.id),
              ),
            ),
          db
            .select({
              totalAgentMessages: sql<number>`COUNT(*)::int`,
              refusalCount: sql<number>`COUNT(*) FILTER (WHERE ${isKnowledgeRefusal})::int`,
              avgLatencyMs: sql<number>`COALESCE(ROUND(AVG(${message.latencyMs}) FILTER (WHERE ${message.latencyMs} IS NOT NULL))::int, 0)`,
              p95LatencyMs: sql<number>`COALESCE((PERCENTILE_DISC(0.95) WITHIN GROUP (ORDER BY ${message.latencyMs}) FILTER (WHERE ${message.latencyMs} IS NOT NULL))::int, 0)`,
            })
            .from(message)
            .innerJoin(
              conversation,
              eq(conversation.id, message.conversationId),
            )
            .where(
              and(
                eq(conversation.workspaceId, workspaceId),
                eq(conversation.agentId, found.id),
                eq(message.senderType, "agent"),
              ),
            ),
          db
            .select({
              totalPromptTokens: sql<number>`COALESCE(SUM(${aiCostEvent.promptTokens}), 0)::int`,
              totalCompletionTokens: sql<number>`COALESCE(SUM(${aiCostEvent.completionTokens}), 0)::int`,
              totalEstimatedCostUsd: sql<number>`COALESCE(SUM(${aiCostEvent.estimatedCostUsd}::numeric), 0)::float8`,
            })
            .from(aiCostEvent)
            .where(
              and(
                eq(aiCostEvent.workspaceId, workspaceId),
                eq(aiCostEvent.agentId, found.id),
              ),
            ),
          db
            .select({ totalLeads: sql<number>`COUNT(*)::int` })
            .from(lead)
            .where(
              and(
                eq(lead.workspaceId, workspaceId),
                eq(lead.agentId, found.id),
              ),
            ),
          db
            .select({
              thumbsUp: sql<number>`COUNT(*) FILTER (WHERE ${messageFeedback.rating} = 'up')::int`,
              thumbsDown: sql<number>`COUNT(*) FILTER (WHERE ${messageFeedback.rating} = 'down')::int`,
            })
            .from(messageFeedback)
            .where(
              and(
                eq(messageFeedback.workspaceId, workspaceId),
                eq(messageFeedback.agentId, found.id),
              ),
            ),
          db
            .select({ openInquiries: sql<number>`COUNT(*)::int` })
            .from(unresolvedInquiry)
            .where(
              and(
                eq(unresolvedInquiry.workspaceId, workspaceId),
                eq(unresolvedInquiry.agentId, found.id),
                eq(unresolvedInquiry.status, "open"),
              ),
            ),
        ]);

      const totalConversations = convAgg?.totalConversations ?? 0;
      const escalatedConversations = convAgg?.escalatedConversations ?? 0;
      const resolvedConversations = totalConversations - escalatedConversations;
      const resolutionRate =
        totalConversations > 0
          ? Number((resolvedConversations / totalConversations).toFixed(4))
          : null;
      const escalationRate =
        totalConversations > 0
          ? Number((escalatedConversations / totalConversations).toFixed(4))
          : 0;

      const thumbsUp = fbAgg?.thumbsUp ?? 0;
      const thumbsDown = fbAgg?.thumbsDown ?? 0;
      const totalFeedback = thumbsUp + thumbsDown;
      const satisfactionRate =
        totalFeedback > 0
          ? Number((thumbsUp / totalFeedback).toFixed(4))
          : null;

      return c.json({
        analytics: {
          totalConversations,
          resolvedConversations,
          escalatedConversations,
          resolutionRate,
          escalationRate,
          totalAgentMessages: msgAgg?.totalAgentMessages ?? 0,
          refusalCount: msgAgg?.refusalCount ?? 0,
          avgLatencyMs: msgAgg?.avgLatencyMs ?? 0,
          p95LatencyMs: msgAgg?.p95LatencyMs ?? 0,
          totalPromptTokens: costAgg?.totalPromptTokens ?? 0,
          totalCompletionTokens: costAgg?.totalCompletionTokens ?? 0,
          totalEstimatedCostUsd: Number(
            (costAgg?.totalEstimatedCostUsd ?? 0).toFixed(6),
          ),
          totalLeads: leadAgg?.totalLeads ?? 0,
          feedback: {
            thumbsUp,
            thumbsDown,
            satisfactionRate,
          },
          openInquiries: openAgg?.openInquiries ?? 0,
        },
      });
    },
  )
  .route("/:agentId/sources", knowledgeRouter)
  .route("/:agentId/chat", chatRouter)
  .route("/:agentId/tools", toolsRouter)
  .route("/:agentId/evals", evalsRouter);

/** The model stored on the agent's latest version, if any. */
async function latestAgentModelName(
  agentId: string,
): Promise<string | undefined> {
  const [latest] = await db
    .select({ modelName: agentVersion.modelName })
    .from(agentVersion)
    .where(eq(agentVersion.agentId, agentId))
    .orderBy(desc(agentVersion.versionNumber))
    .limit(1);
  return latest?.modelName;
}

/**
 * Procedure steps (issue #476) and flow HTTP nodes (issue #494) may only
 * name the agent's enabled HTTP actions: the chat turn offers no others,
 * and every call still passes the tool's approval gate. Only newly named
 * tools are checked against the latest version, so an action turned off
 * since never blocks other edits.
 */
async function assertStepToolsEnabled(
  workspaceId: string,
  agentId: string,
  input: { procedures?: AgentProcedure[]; flows?: AgentFlow[] },
): Promise<void> {
  const flowRefs = input.flows ? flowToolReferences(input.flows) : [];
  const named = [...(input.procedures ?? []), ...flowRefs].some((p) =>
    p.steps.some((step) => step.toolId),
  );
  if (!named) return;
  const [latest] = await db
    .select({
      procedures: agentVersion.procedures,
      flows: agentVersion.flows,
    })
    .from(agentVersion)
    .where(eq(agentVersion.agentId, agentId))
    .orderBy(desc(agentVersion.versionNumber))
    .limit(1);
  const enabled = await db
    .select({ id: agentTool.id })
    .from(agentTool)
    .where(
      and(
        eq(agentTool.workspaceId, workspaceId),
        eq(agentTool.agentId, agentId),
        eq(agentTool.enabled, true),
        eq(agentTool.kind, "http_action"),
      ),
    );
  const enabledIds = new Set(enabled.map((row) => row.id));
  const missingInProcedures = findUnavailableProcedureTools(
    input.procedures ?? [],
    enabledIds,
    latest?.procedures ?? [],
  );
  if (missingInProcedures.length > 0) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "agent.procedure_tool_unavailable",
      message: `Procedure steps name tools that are not enabled on this agent: ${missingInProcedures.join(", ")}`,
    });
  }
  const missingInFlows = findUnavailableProcedureTools(
    flowRefs,
    enabledIds,
    flowToolReferences(latest?.flows ?? []),
  );
  if (missingInFlows.length > 0) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "agent.flow_tool_unavailable",
      message: `Flow actions name tools that are not enabled on this agent: ${missingInFlows.join(", ")}`,
    });
  }
}
