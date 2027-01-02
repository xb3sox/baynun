import * as z from "zod";

import { AGENT_TEMPLATES } from "@workspace/shared/constants";

import { isolate } from "~/modules/common/records/format";

import type { AgentTemplateLanguage } from "@workspace/shared/constants";

/** How the agent writes Arabic replies (issue #101); mirrors the API. */
export const AGENT_REPLY_STYLES = ["mirror", "saudi", "msa"] as const;
export type AgentReplyStyle = (typeof AGENT_REPLY_STYLES)[number];

export function isAgentReplyStyle(value: unknown): value is AgentReplyStyle {
  return AGENT_REPLY_STYLES.some((style) => style === value);
}

/** The slice of GET /agents/:id the create flow reads. */
export const flowAgentSchema = z.object({
  agent: z.object({
    id: z.string(),
    name: z.string(),
    /** Its address in the chat link. */
    slug: z.string(),
    status: z.string(),
    currentReleaseId: z.string().nullable(),
    suggestedPrompts: z.array(z.string()).nullable(),
  }),
  latestVersion: z
    .object({
      id: z.string(),
      versionNumber: z.number(),
      systemPrompt: z.string(),
      replyStyle: z.enum(AGENT_REPLY_STYLES).optional(),
      /** The stored model; the plan default answers when it is off-plan. */
      modelName: z.string().optional(),
    })
    .nullable(),
  /** The version customers get now; null before the first release. */
  publishedVersionNumber: z.number().nullable().optional(),
  /**
   * The model of the version chat answers with: the current release's, so a
   * model saved on a published agent waits for the next release.
   */
  activeModelName: z.string().nullable().optional(),
  modelConfigured: z.boolean().optional(),
  /** "unconfigured": production without a provider, chat answers 503. */
  modelMode: z.enum(["openai", "offline", "unconfigured"]).optional(),
  /** Detected by the API from the agent's content; null when unclear. */
  language: z.enum(["ar", "en"]).nullable().optional(),
});

export type FlowAgent = z.infer<typeof flowAgentSchema>;

/** Customers already get the newest version: there is nothing to publish. */
export const isUpToDate = ({
  latestVersion,
  publishedVersionNumber,
}: Pick<FlowAgent, "latestVersion" | "publishedVersionNumber">) =>
  !!latestVersion && latestVersion.versionNumber === publishedVersionNumber;

/** The first questions to try: never none, or a new owner faces a blank chat. */
export const starterQuestions = (
  suggestedPrompts: readonly string[] | null,
  language: AgentTemplateLanguage,
) =>
  suggestedPrompts?.length
    ? suggestedPrompts
    : AGENT_TEMPLATES[0].questions[language];

/**
 * The instructions with the business by name: the server puts it in the place
 * of `{{company_name}}` before each reply.
 */
export const namedInstructions = (systemPrompt: string, businessName: string) =>
  systemPrompt.replaceAll(/\{?\{company_name\}\}?/g, () =>
    isolate(businessName),
  );
