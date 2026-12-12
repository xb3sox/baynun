import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import { and, eq } from "@workspace/db";
import { member } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUser,
  validate,
} from "../../middleware";
import {
  checkAndConsumeRateLimits,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import { RATE_LIMIT_WINDOW_MS } from "../abuse/service";
import { assistantNotConfiguredError, isChatLive } from "../ai/provider";
import { askOwnerAssistant } from "./service";

import type { AssistantDependencies } from "./service";
import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

/** Questions one person may ask per minute (each runs several queries). */
const ASSISTANT_REQUESTS_PER_MINUTE = 10;
const REPORT_LOCALES = ["ar", "en"] as const;

const chatSchema = z.object({
  locale: z.enum(REPORT_LOCALES).default("ar"),
  // The conversation so far, oldest first; the last one is the question.
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(4000),
      }),
    )
    .min(1)
    .max(20)
    .refine((messages) => messages.at(-1)?.role === "user", {
      message: "The last message must be the question",
    }),
});

const reportSettingsSchema = z.object({
  enabled: z.boolean(),
  /** The report's language; null: the default locale. */
  locale: z.enum(REPORT_LOCALES).nullable(),
});

/** Owners and admins only: the assistant reads every conversation. */
const ownerOrAdmin = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.ADMIN,
  })(c, next);

const ownMember = (workspaceId: string, userId: string) =>
  and(eq(member.organizationId, workspaceId), eq(member.userId, userId));

async function readReportSettings(workspaceId: string, userId: string) {
  const [row] = await db
    .select({
      enabled: member.weeklyReportEnabled,
      locale: member.weeklyReportLocale,
    })
    .from(member)
    .where(ownMember(workspaceId, userId))
    .limit(1);
  if (!row) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "error.forbidden",
    });
  }
  return {
    enabled: row.enabled,
    locale: REPORT_LOCALES.find((locale) => locale === row.locale) ?? null,
  };
}

/**
 * Issue #512: the owner assistant (`POST /chat`) and the caller's weekly
 * report settings. `deps` injects a fake model in tests; without it, the
 * route answers only with a live provider (no canned answers).
 */
export function createAssistantRouter(deps: AssistantDependencies = {}) {
  return new Hono<{ Variables: { user: User } }>()
    .use(enforceAuth)
    .post(
      "/chat",
      enforceVerifiedUser,
      ownerOrAdmin,
      validate("json", chatSchema),
      async (c) => {
        const workspaceId = c.req.param("id") ?? "";
        const outcome = await checkAndConsumeRateLimits([
          {
            scope: "session",
            key: `assistant:user:${c.var.user.id}`,
            limit: ASSISTANT_REQUESTS_PER_MINUTE,
            windowMs: RATE_LIMIT_WINDOW_MS,
          },
        ]);
        if (!outcome.allowed && outcome.exceeded) {
          throwRateLimitExceeded(outcome.exceeded);
        }
        if (!deps.model && !isChatLive()) throw assistantNotConfiguredError();

        const body = c.req.valid("json");
        const answer = await askOwnerAssistant(
          {
            workspaceId,
            locale: body.locale,
            messages: body.messages,
            signal: c.req.raw.signal,
          },
          deps,
        );
        // Workspace data (contact names, messages): never cached.
        c.header("cache-control", "private, no-store");
        return c.json(answer);
      },
    )
    .get("/report-settings", ownerOrAdmin, async (c) => {
      c.header("cache-control", "private, no-store");
      return c.json(
        await readReportSettings(c.req.param("id") ?? "", c.var.user.id),
      );
    })
    .put(
      "/report-settings",
      enforceVerifiedUser,
      ownerOrAdmin,
      validate("json", reportSettingsSchema),
      async (c) => {
        const workspaceId = c.req.param("id") ?? "";
        const body = c.req.valid("json");
        // The caller's own row only: one person's choice never changes
        // another's.
        await db
          .update(member)
          .set({
            weeklyReportEnabled: body.enabled,
            weeklyReportLocale: body.locale,
          })
          .where(ownMember(workspaceId, c.var.user.id));
        return c.json(await readReportSettings(workspaceId, c.var.user.id));
      },
    );
}

export const assistantRouter = createAssistantRouter();
