"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import {
  claimDemoBotForUser,
  createPublicDemoBot,
  demoStoreUrlSchema,
} from "@workspace/api/demo";
import { acceptAgreement } from "@workspace/auth/server";
import { config } from "@workspace/i18n";
import { getTranslation } from "@workspace/i18n/server";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { pathsConfig } from "~/config/paths";
import { getLiveSession } from "~/lib/auth/server";

import {
  CLAIM_COOKIE_MAX_AGE,
  demoClaimCookie,
  demoClaimPath,
  demoPath,
} from "./links";

const resolveLocale = (locale: unknown) =>
  typeof locale === "string" && config.locales.includes(locale)
    ? locale
    : config.defaultLocale;

const text = (value: FormDataEntryValue | null) =>
  typeof value === "string" ? value : "";

export interface DemoFormState {
  error: string | null;
}

const ERROR_KEYS = {
  429: "demo.form.tooMany",
  403: "demo.form.blocked",
} as const;

/**
 * The public demo form (issue #580): limited per IP, per store domain and
 * in total, SSRF-checked, then opens the demo page. `locale` comes from the
 * form: the route locale cannot be read inside a Server Action.
 */
export const createDemoAction = async (
  _previous: DemoFormState,
  form: FormData,
): Promise<DemoFormState> => {
  const locale = resolveLocale(form.get("locale"));
  const { t } = await getTranslation({ ns: "marketing", locale });

  const storeUrl = text(form.get("storeUrl"));
  if (!demoStoreUrlSchema.safeParse(storeUrl).success) {
    return { error: t("demo.form.invalid") };
  }

  let token: string;
  let claimToken: string | null;
  try {
    ({ token, claimToken } = await createPublicDemoBot({
      storeUrl,
      locale,
      headers: await headers(),
    }));
  } catch (error) {
    const status = error instanceof HttpException ? error.status : undefined;
    if (status === 429 || status === 403) {
      return { error: t(ERROR_KEYS[status]) };
    }
    if (status === 400 || status === 404 || status === 422) {
      return { error: t("demo.form.blocked") };
    }
    logger.error(error, "Demo bot creation failed");
    const { t: tCommon } = await getTranslation({ ns: "common", locale });
    return { error: tCommon("error.general") };
  }
  // Only this browser can claim the demo: the share link chats, no more.
  if (claimToken) {
    (await cookies()).set(demoClaimCookie(token), claimToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: CLAIM_COOKIE_MAX_AGE,
    });
  }
  redirect(`/${locale}${demoPath(token)}`);
};

const CLAIM_ERRORS: Record<string, string> = {
  "billing.agent_quota_exceeded": "quota",
  "demo.claim_forbidden": "forbidden",
  "demo.verify_email": "verify",
  "demo.agreement_required": "agreement",
};

/**
 * "Claim this agent": into the chosen workspace, or a new one. Signed-out
 * visitors go to signup first and come back to the demo page. The claim
 * secret comes only from the httpOnly cookie (set at creation, or by the
 * sales claim link); the account's email must be verified (checked here
 * and in the service).
 */
export const claimDemoAction = async (form: FormData) => {
  const locale = resolveLocale(form.get("locale"));
  const token = text(form.get("token"));
  const workspaceId = text(form.get("workspaceId")) || null;
  const cookieStore = await cookies();
  const key = cookieStore.get(demoClaimCookie(token))?.value ?? null;
  const withClaim = (outcome: string) =>
    `/${locale}${demoPath(token)}?claim=${outcome}`;

  const session = await getLiveSession();
  if (!session) redirect(`/${locale}${demoClaimPath(token)}`);
  if (!session.user.emailVerified) redirect(withClaim("verify"));

  // Ticked next to "new workspace" (#1031); support staff cannot accept in a
  // customer's name. The service refuses the claim without an acceptance.
  const agreementVersion = text(form.get("agreementVersion"));

  let target: string;
  try {
    if (agreementVersion && !session.session.impersonatedBy) {
      await acceptAgreement({
        userId: session.user.id,
        version: agreementVersion,
      });
    }
    const claimed = await claimDemoBotForUser({
      token,
      claimToken: key,
      userId: session.user.id,
      workspaceId,
      headers: await headers(),
    });
    target = pathsConfig.dashboard
      .organization(claimed.workspaceSlug)
      .agents.detail(claimed.agentId);
  } catch (error) {
    const code = error instanceof HttpException ? error.code : undefined;
    if (!(error instanceof HttpException)) {
      logger.error(error, "Demo bot claim failed");
    }
    redirect(withClaim((code && CLAIM_ERRORS[code]) ?? "failed"));
  }
  cookieStore.delete(demoClaimCookie(token));
  redirect(`/${locale}${target}`);
};
