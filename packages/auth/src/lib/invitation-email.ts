import { tryGetCurrentAuthEndpointContext } from "@better-auth/core/context";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { createHash } from "node:crypto";
import * as z from "zod";

import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { getLocaleFromRequest } from "@workspace/i18n/server";

import { createInviteToken, INVITE_TOKEN_PARAM } from "./invite-token";
import { consumeInvitationEmailBuckets } from "./rate-limit";
import { getUrl } from "./utils";

interface InvitationEmail {
  id: string;
  email: string;
  organizationId: string;
}

/**
 * The workspace invitation link. It carries the invite token (#1030), so it
 * is built from the configured app URL and not from the request; without that
 * setting it is on the origin of the request, with no token.
 */
const getInvitationUrl = (
  { id, email }: InvitationEmail,
  request: Request | undefined,
) => {
  const appUrl = process.env.URL?.trim();
  const url = new URL("/auth/join", appUrl || getUrl({ request }));
  if (appUrl)
    url.searchParams.set(INVITE_TOKEN_PARAM, createInviteToken(email));
  url.searchParams.set("invitationId", id);
  url.searchParams.set("email", email);
  return url.toString();
};

/** Refuses when a workspace has sent its share of invitation emails. */
export const consumeInvitationEmailLimit = async ({
  organizationId,
  email,
}: Omit<InvitationEmail, "id">) => {
  const recipient = createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex");
  const { allowed, retryAfter } = await consumeInvitationEmailBuckets(
    organizationId,
    recipient,
  );
  if (allowed) return;
  // A short wait is a limit that could not be checked, not the day's share:
  // without the code the answer reads as "too many attempts, try again".
  const isDailyLimit = (retryAfter ?? 0) > 60;
  throw new APIError(
    "TOO_MANY_REQUESTS",
    {
      ...(isDailyLimit && { code: "INVITATION_EMAIL_LIMIT_REACHED" }),
      message: "Too many invitation emails. Try again later.",
    },
    { "X-Retry-After": String(retryAfter ?? 1) },
  );
};

interface InvitationNames {
  inviter: { name: string; email: string };
  workspace: string;
}

/** Runs like Better Auth's own emails: after the answer, failures logged. */
const sendInvitationEmail = async (
  invitation: InvitationEmail,
  { inviter, workspace }: InvitationNames,
) => {
  const ctx = tryGetCurrentAuthEndpointContext();
  const request = ctx?.request;
  const email = sendEmail({
    to: invitation.email,
    template: EmailTemplate.ORGANIZATION_INVITATION,
    locale: getLocaleFromRequest(request),
    variables: {
      url: getInvitationUrl(invitation, request),
      inviter: inviter.name,
      inviterEmail: inviter.email,
      organization: workspace,
    },
  });
  await (ctx ? ctx.context.runInBackgroundOrAwait(email) : email);
};

/** Invitations created by the running request, which got their email. */
const created = new Set<string>();

/** For the hook that runs once a new invitation is stored and in the limit. */
export const sendNewInvitationEmail = async (
  invitation: InvitationEmail,
  names: InvitationNames,
) => {
  created.add(invitation.id);
  await sendInvitationEmail(invitation, names);
};

const invitationSchema = z.object({
  id: z.string(),
  email: z.string(),
  organizationId: z.string(),
});

/**
 * `hooks.after` of invite-member: the email of a resend, which runs none of
 * the invitation hooks. `sendInvitationEmail` of the plugin is not set, since
 * Better Auth calls it before the member limit is checked again.
 */
export const resendInvitationAfterHook = createAuthMiddleware(async (ctx) => {
  if (ctx.path !== "/organization/invite-member") return;
  const { data: invitation } = invitationSchema.safeParse(ctx.context.returned);
  if (!invitation || created.delete(invitation.id)) return;

  await consumeInvitationEmailLimit(invitation);
  const [workspace] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, invitation.organizationId));
  const { name = "", email = "" } = ctx.context.session?.user ?? {};
  await sendInvitationEmail(invitation, {
    inviter: { name, email },
    workspace: workspace?.name ?? "",
  });
});
