import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta } from "../audit/service";
import { getVoiceMinuteQuota } from "./metering";
import { getVoiceProviders } from "./providers";
import { setVoiceNumberRecording } from "./recording";
import {
  connectVoiceNumber,
  disconnectVoiceNumber,
  listVoiceCalls,
  listVoiceNumbers,
  serializeVoiceCall,
  serializeVoiceNumber,
  verifyVoiceNumber,
  VOICE_NUMBER_PROVIDERS,
} from "./service";

import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const connectSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
  phoneNumber: z.string().trim().min(6).max(32),
  provider: z.enum(VOICE_NUMBER_PROVIDERS),
});

const verifySchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
});

const recordingSchema = z.object({ recordCalls: z.boolean() });

const memberAtLeast =
  (role: MemberRole) =>
  <P extends string>(
    c: Context<{ Variables: { user: User } }, P>,
    next: Next,
  ) =>
    enforceMembership({ organizationId: c.req.param("id") ?? "", role })(
      c,
      next,
    );

function actorOf(c: Context<{ Variables: { user: User } }>) {
  return {
    workspaceId: c.req.param("id") ?? "",
    userId: c.var.user.id,
    ...extractRequestAuditMeta(c),
  };
}

/** `/api/organizations/:id/channels/voice`: numbers (admins), calls (members). */
export const voiceChannelRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/numbers", memberAtLeast(MemberRole.ADMIN), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const [numbers, minutes] = await Promise.all([
      listVoiceNumbers(workspaceId),
      getVoiceMinuteQuota(workspaceId),
    ]);
    return c.json({
      numbers: numbers.map(serializeVoiceNumber),
      minutes,
      // Calls are refused until speech providers are set up (#481).
      providersConfigured: getVoiceProviders() !== null,
    });
  })
  .post(
    "/numbers",
    memberAtLeast(MemberRole.ADMIN),
    validate("json", connectSchema),
    async (c) => {
      const { row, verification } = await connectVoiceNumber(
        actorOf(c),
        c.req.valid("json"),
      );
      return c.json({ number: serializeVoiceNumber(row), verification }, 201);
    },
  )
  .post(
    "/numbers/:numberId/verify",
    memberAtLeast(MemberRole.ADMIN),
    validate("json", verifySchema),
    async (c) => {
      const row = await verifyVoiceNumber(
        actorOf(c),
        c.req.param("numberId"),
        c.req.valid("json").code,
      );
      return c.json({ number: serializeVoiceNumber(row) });
    },
  )
  .patch(
    "/numbers/:numberId",
    memberAtLeast(MemberRole.ADMIN),
    validate("json", recordingSchema),
    async (c) => {
      const row = await setVoiceNumberRecording(
        actorOf(c),
        c.req.param("numberId"),
        c.req.valid("json").recordCalls,
      );
      return c.json({ number: serializeVoiceNumber(row) });
    },
  )
  .delete("/numbers/:numberId", memberAtLeast(MemberRole.ADMIN), async (c) => {
    await disconnectVoiceNumber(actorOf(c), c.req.param("numberId"));
    return c.json({ success: true });
  })
  .get("/calls", memberAtLeast(MemberRole.MEMBER), async (c) =>
    c.json({
      calls: (await listVoiceCalls(c.req.param("id") ?? "")).map(
        serializeVoiceCall,
      ),
    }),
  );
