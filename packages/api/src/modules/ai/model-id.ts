/**
 * Provider-qualified chat model ids (issue #534): `anthropic:claude-…`,
 * `google:gemini-…`, `compat:<served name>` (a self-hosted OpenAI-compatible
 * server such as vLLM with Jais or ALLaM). A bare name is OpenAI's, or the
 * AI_BASE_URL endpoint's: the names agents have stored since #102 stay
 * valid. Pure, no env import: the pricing table reads it.
 */

export const CHAT_MODEL_PROVIDERS = [
  "openai",
  "anthropic",
  "google",
  "compat",
] as const;

export type ChatModelProvider = (typeof CHAT_MODEL_PROVIDERS)[number];

/**
 * Where a provider processes chat data (issue #671, PDPL): `us` (United
 * States), `global` (any region the provider runs in) or `self_hosted`
 * (the operator's own server). Keep in step with the sub-processors page.
 */
export type ChatModelDataLocation = "us" | "global" | "self_hosted";

export const CHAT_MODEL_PROVIDER_DATA_LOCATION: Readonly<
  Record<ChatModelProvider, ChatModelDataLocation>
> = {
  openai: "us",
  anthropic: "us",
  google: "global",
  compat: "self_hosted",
};

export interface ChatModelId {
  provider: ChatModelProvider;
  /** The model name the provider knows. */
  name: string;
}

const isChatModelProvider = (value: string): value is ChatModelProvider =>
  (CHAT_MODEL_PROVIDERS as readonly string[]).includes(value);

/**
 * Splits off a known provider prefix. Any other colon belongs to the name
 * (an Ollama tag such as `qwen3:4b`), which then stays OpenAI's.
 */
export function parseChatModelId(id: string): ChatModelId {
  const at = id.indexOf(":");
  const prefix = id.slice(0, Math.max(at, 0));
  const name = id.slice(at + 1);
  return at > 0 && name && isChatModelProvider(prefix)
    ? { provider: prefix, name }
    : { provider: "openai", name: id };
}

/** The id a model is stored and priced under: OpenAI's keep the bare name. */
export function canonicalChatModelId(id: string): string {
  const { provider, name } = parseChatModelId(id);
  return provider === "openai" ? name : `${provider}:${name}`;
}
