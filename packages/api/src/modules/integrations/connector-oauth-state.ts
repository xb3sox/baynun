/**
 * The signed OAuth `state` of the knowledge connectors (issue #513): who
 * started the connect, for which workspace, HMAC-signed with the app's
 * client secret and valid for 10 minutes.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

const STATE_TTL_MS = 10 * 60_000;

/**
 * Where the browser goes back to after the connect: a dashboard path of this
 * app only (no host, no `//`, no query), so the state cannot redirect away.
 */
export const connectorReturnPathSchema = z
  .string()
  .max(300)
  .regex(/^\/dashboard(\/[A-Za-z0-9_-]+)*$/);

const stateSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  returnPath: connectorReturnPathSchema.optional(),
  nonce: z.string().min(1),
  expiresAt: z.number(),
});

export type ConnectorOAuthState = z.infer<typeof stateSchema>;

function sign(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payload, "utf8").digest();
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createConnectorState(
  input: { workspaceId: string; userId: string; returnPath?: string },
  secret: string,
  now: number = Date.now(),
): string {
  const state: ConnectorOAuthState = {
    ...input,
    nonce: randomBytes(16).toString("base64url"),
    expiresAt: now + STATE_TTL_MS,
  };
  const payload = Buffer.from(JSON.stringify(state), "utf8").toString(
    "base64url",
  );
  return `${payload}.${sign(payload, secret).toString("base64url")}`;
}

/** Throws 400 `<code>.invalid_state` when forged, malformed or expired. */
export function verifyConnectorState(
  rawState: string,
  secret: string,
  code: string,
  now: number = Date.now(),
): ConnectorOAuthState {
  const invalid = new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: `${code}.invalid_state`,
    message: "OAuth state is invalid or expired",
  });
  const [payload, signature, extra] = rawState.split(".");
  if (!payload || !signature || extra !== undefined) throw invalid;
  if (!safeEqual(Buffer.from(signature, "base64url"), sign(payload, secret))) {
    throw invalid;
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw invalid;
  }
  const parsed = stateSchema.safeParse(decoded);
  if (!parsed.success || parsed.data.expiresAt < now) throw invalid;
  return parsed.data;
}

/** The callback's redirect: the state's dashboard path, flagged `connected`. */
export function connectorReturnUrl(
  baseUrl: string,
  state: ConnectorOAuthState,
  flag: string,
): string {
  return `${baseUrl}${state.returnPath ?? "/dashboard"}?${flag}=connected`;
}
