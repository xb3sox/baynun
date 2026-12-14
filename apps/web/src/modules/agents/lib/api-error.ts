import * as z from "zod";

const apiErrorBodySchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  errorMessage: z.string().optional(),
});

/** A failed API call with the error code and the (server-translated) message. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function toApiError(res: {
  status: number;
  json: () => Promise<unknown>;
}): Promise<ApiError> {
  const parsed = apiErrorBodySchema.safeParse(
    await res.json().catch(() => null),
  );
  const body = parsed.success ? parsed.data : {};
  return new ApiError(
    res.status,
    body.code,
    body.errorMessage ?? body.message ?? "",
  );
}

const chatErrorBodySchema = apiErrorBodySchema.extend({
  status: z.number().int(),
});

/**
 * The chat transport (AI SDK) rejects with the response body as the error
 * message. Rebuilds the API error from it, or null for any other failure.
 */
export function apiErrorFromChatError(error: Error): ApiError | null {
  let body: unknown;
  try {
    body = JSON.parse(error.message);
  } catch {
    return null;
  }
  const parsed = chatErrorBodySchema.safeParse(body);
  if (!parsed.success) return null;
  return new ApiError(
    parsed.data.status,
    parsed.data.code,
    parsed.data.errorMessage ?? parsed.data.message ?? "",
  );
}

export type ApiErrorKind =
  | "verifyEmail"
  | "forbidden"
  | "crawlEmpty"
  | "siteNotFound"
  | "siteTimeout"
  | "siteBlocked"
  | "siteUnreadable"
  | "agentQuota"
  | "sourceLimit"
  | "storageQuota"
  | "spendCap"
  | "modelNotInPlan"
  | "scheduleNotInPlan"
  | "evalNoScenarios"
  | "evalScenarioLimit"
  | "evalRunInProgress"
  | "evalGateFailed"
  | "network"
  | "server";

/**
 * Maps an API failure to the message the create flow shows. The API answers
 * both "email not verified" and "missing permission" with `error.forbidden`,
 * so the caller passes whether the signed-in user is verified.
 */
export function classifyApiError(
  error: unknown,
  { emailVerified }: { emailVerified: boolean | undefined },
): ApiErrorKind {
  if (!(error instanceof ApiError)) return "network";
  const code = error.code ?? "";
  if (error.status === 403 && code === "error.forbidden") {
    return emailVerified === false ? "verifyEmail" : "forbidden";
  }
  if (code === "knowledge.crawl_empty") return "crawlEmpty";
  if (code === "ssrf.dns_resolution_failed") return "siteNotFound";
  if (code === "http.timeout") return "siteTimeout";
  if (code.startsWith("ssrf.")) return "siteBlocked";
  if (code.startsWith("http.")) return "siteUnreadable";
  if (code === "billing.agent_quota_exceeded") return "agentQuota";
  if (code === "knowledge.source_limit_reached") return "sourceLimit";
  if (code === "billing.storage_quota_exceeded") return "storageQuota";
  if (code === "abuse.spend_cap_exceeded") return "spendCap";
  if (code === "agent.model_not_in_plan") return "modelNotInPlan";
  if (code === "billing.scheduled_resync_required") return "scheduleNotInPlan";
  if (code === "eval.no_scenarios") return "evalNoScenarios";
  if (code === "eval.scenario_limit") return "evalScenarioLimit";
  if (code === "eval.run_in_progress") return "evalRunInProgress";
  if (code === "agent.eval_gate_failed") return "evalGateFailed";
  return "server";
}

/** The API's catch-all answer ("Something went wrong, please try again."). */
const GENERIC_ERROR_CODES = new Set(["common:error.general", "error.general"]);

/**
 * The API's own sentence to show instead of the create flow's copy for
 * `kind`, or null. Only an unmapped (`server`) failure with a specific code
 * keeps it: the API translated it for the request's locale. The permission
 * refusal and the catch-all answer say nothing about what to do next, so the
 * flow's own sentence wins for them.
 */
export function specificApiMessage(
  error: unknown,
  kind: ApiErrorKind,
): string | null {
  if (kind !== "server" || !(error instanceof ApiError)) return null;
  if (!error.code || GENERIC_ERROR_CODES.has(error.code)) return null;
  return error.message || null;
}
