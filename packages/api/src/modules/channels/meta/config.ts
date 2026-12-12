/**
 * Meta app configuration for Messenger and Instagram DMs (issue #107): one
 * platform-wide Meta app (`META_APP_ID`, `META_APP_SECRET`) whose webhook
 * every connected Page delivers to, and the simulator gate. Unset app
 * credentials disable the OAuth connect and refuse every webhook delivery;
 * the simulator never runs in production.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { NodeEnv } from "@workspace/shared/constants";

import { env } from "../../../env";
import { META_GRAPH_API_VERSION } from "../../whatsapp/graph-provider";

export interface MetaAppConfig {
  appId: string;
  appSecret: string;
  /** Echoed back to Meta's GET handshake; null refuses the handshake. */
  verifyToken: string | null;
  /** Public origin of this deployment, without a trailing slash. */
  baseUrl: string;
}

/** Permissions the OAuth dialog asks for (Pages, Messenger, Instagram). */
export const META_OAUTH_SCOPES = [
  "pages_show_list",
  "pages_manage_metadata",
  "pages_messaging",
  "instagram_basic",
  "instagram_manage_messages",
  "business_management",
];

export const META_CALLBACK_PATH = "/api/channels/meta/oauth/callback";
const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * The state's nonce also rides in this httpOnly cookie, scoped to the
 * callback and cleared there: a state works once, in the browser that
 * started the sign-in.
 */
export const META_OAUTH_NONCE_COOKIE = "meta_oauth_nonce";
export const META_OAUTH_COOKIE_PATH = "/api/channels/meta/oauth";
export const META_OAUTH_STATE_TTL_SECONDS = STATE_TTL_MS / 1000;

let configTestOverride: MetaAppConfig | null | undefined;
let simulatorTestOverride: boolean | null = null;

/** The Meta app this deployment uses; null when it is not configured. */
export function getMetaAppConfig(): MetaAppConfig | null {
  if (configTestOverride !== undefined) return configTestOverride;
  const appId = env.META_APP_ID?.trim();
  const appSecret = env.META_APP_SECRET?.trim();
  const baseUrl = env.URL?.trim().replace(/\/+$/, "");
  if (!appId || !appSecret || !baseUrl) return null;
  return {
    appId,
    appSecret,
    verifyToken: env.META_WEBHOOK_VERIFY_TOKEN?.trim() || null,
    baseUrl,
  };
}

/** Test hook: a fixed config (null: unconfigured; undefined: from env). */
export function setMetaAppConfigForTest(
  config: MetaAppConfig | null | undefined,
) {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  configTestOverride = config;
}

/** Never in production; elsewhere only with META_SIMULATOR_ENABLED=true. */
export function isMetaSimulatorAllowed(
  nodeEnv: string,
  flag: boolean | undefined,
): boolean {
  return nodeEnv !== NodeEnv.PRODUCTION && flag === true;
}

export function isMetaSimulatorEnabled(): boolean {
  return isMetaSimulatorAllowed(
    env.NODE_ENV,
    simulatorTestOverride ?? env.META_SIMULATOR_ENABLED,
  );
}

/** Test hook; ignored in production (the gate itself also refuses there). */
export function setMetaSimulatorEnabledForTest(value: boolean | null) {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  simulatorTestOverride = value;
}

// ---------------------------------------------------------------------------
// OAuth state: signed, short-lived, bound to the user who started it
// ---------------------------------------------------------------------------

const stateSchema = z.object({
  workspaceId: z.string().min(1).max(128),
  userId: z.string().min(1).max(128),
  agentId: z.string().min(1).max(128),
  nonce: z.string().min(16).max(64),
  expiresAt: z.number().int().positive(),
});

export type MetaOAuthState = z.infer<typeof stateSchema>;

function sign(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret)
    .update(`meta-oauth:${payload}`, "utf8")
    .digest();
}

/** A signed state for Meta's dialog, and its nonce (the cookie's value). */
export function createMetaOAuthState(
  input: { workspaceId: string; userId: string; agentId: string },
  secret: string,
  now: number = Date.now(),
): { state: string; nonce: string } {
  const nonce = randomBytes(16).toString("base64url");
  const content: MetaOAuthState = {
    ...input,
    nonce,
    expiresAt: now + STATE_TTL_MS,
  };
  const payload = Buffer.from(JSON.stringify(content), "utf8").toString(
    "base64url",
  );
  return {
    state: `${payload}.${sign(payload, secret).toString("base64url")}`,
    nonce,
  };
}

/** The callback's cookie carries the state's nonce (constant-time). */
export function metaOAuthNonceMatches(
  state: MetaOAuthState,
  cookie: string | undefined,
): boolean {
  if (!cookie) return false;
  const left = Buffer.from(cookie, "utf8");
  const right = Buffer.from(state.nonce, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The state's content; null when forged, malformed or expired. */
export function verifyMetaOAuthState(
  rawState: string,
  secret: string,
  now: number = Date.now(),
): MetaOAuthState | null {
  const [payload, signature, extra] = rawState.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const presented = Buffer.from(signature, "base64url");
  const expected = sign(payload, secret);
  if (
    presented.length !== expected.length ||
    !timingSafeEqual(presented, expected)
  ) {
    return null;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = stateSchema.safeParse(decoded);
  return parsed.success && parsed.data.expiresAt >= now ? parsed.data : null;
}

/** Meta's OAuth dialog for this app, returning to the callback. */
export function buildMetaOAuthUrl(config: MetaAppConfig, state: string) {
  const url = new URL(
    `https://www.facebook.com/${META_GRAPH_API_VERSION}/dialog/oauth`,
  );
  url.searchParams.set("client_id", config.appId);
  url.searchParams.set("redirect_uri", metaRedirectUri(config));
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", META_OAUTH_SCOPES.join(","));
  return url.toString();
}

export function metaRedirectUri(config: MetaAppConfig): string {
  return `${config.baseUrl}${META_CALLBACK_PATH}`;
}
