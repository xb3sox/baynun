import { describe, expect, it } from "vitest";

import { resolveLanguageModel, resolveAiConfig } from "../ai/provider";
import { resolveLiveEvalModels } from "./live-eval-provider";

describe("resolveLiveEvalModels", () => {
  it("defaults to the OpenAI baseline with the nano cascade", () => {
    expect(resolveLiveEvalModels({ provider: undefined })).toEqual({
      ok: true,
      models: {
        provider: "openai",
        keyEnv: "OPENAI_API_KEY",
        chatModel: "gpt-4o-mini",
        cascadeModel: "gpt-4.1-nano",
        embeddingModel: "text-embedding-3-small",
      },
    });
  });

  it("uses each provider's default model and key, without a cascade", () => {
    const google = resolveLiveEvalModels({ provider: "google" });
    expect(google.ok && google.models).toMatchObject({
      keyEnv: "GOOGLE_GENERATIVE_AI_API_KEY",
      chatModel: "google:gemini-3.5-flash-lite",
      cascadeModel: "",
    });
    const anthropic = resolveLiveEvalModels({ provider: "anthropic" });
    expect(anthropic.ok && anthropic.models).toMatchObject({
      keyEnv: "ANTHROPIC_API_KEY",
      chatModel: "anthropic:claude-haiku-5-5",
      cascadeModel: "",
    });
  });

  it("prefixes bare model ids with the chosen provider", () => {
    const result = resolveLiveEvalModels({
      provider: "anthropic",
      chatModel: "claude-sonnet-5-5",
      cascadeModel: "anthropic:claude-haiku-5-5",
    });
    expect(result.ok && result.models).toMatchObject({
      chatModel: "anthropic:claude-sonnet-5-5",
      cascadeModel: "anthropic:claude-haiku-5-5",
    });
  });

  it("drops a cascade model equal to the chat model", () => {
    const result = resolveLiveEvalModels({
      provider: "openai",
      chatModel: "gpt-4.1-nano",
    });
    expect(result.ok && result.models.cascadeModel).toBe("");
  });

  it("refuses a model without a built-in price (it would cost $0)", () => {
    expect(
      resolveLiveEvalModels({
        provider: "openai",
        chatModel: "gpt-9-unlisted",
      }),
    ).toEqual({
      ok: false,
      error:
        "chat_model gpt-9-unlisted has no built-in price (pricing.ts): add one before comparing it",
    });
    expect(
      resolveLiveEvalModels({ provider: "google", cascadeModel: "gemini-x" })
        .ok,
    ).toBe(false);
  });

  it("refuses an unknown provider, another provider's model and bad ids", () => {
    expect(resolveLiveEvalModels({ provider: "mistral" }).ok).toBe(false);
    expect(
      resolveLiveEvalModels({
        provider: "google",
        chatModel: "anthropic:claude-haiku-5-5",
      }).ok,
    ).toBe(false);
    expect(
      resolveLiveEvalModels({ provider: "openai", cascadeModel: "google:x" })
        .ok,
    ).toBe(false);
    expect(
      resolveLiveEvalModels({ provider: "openai", chatModel: "a b;rm" }).ok,
    ).toBe(false);
  });

  it("routes the resolved chat model to the chosen provider (fake fetch)", async () => {
    const result = resolveLiveEvalModels({ provider: "google" });
    if (!result.ok) throw new Error(result.error);
    const hosts: string[] = [];
    const fakeFetch: typeof globalThis.fetch = async (url) => {
      const href = url instanceof Request ? url.url : url.toString();
      hosts.push(new URL(href).host);
      return Response.json(
        {
          error: {
            code: 400,
            message: "fake refusal",
            status: "INVALID_ARGUMENT",
          },
        },
        { status: 400 },
      );
    };
    const config = resolveAiConfig({
      OPENAI_API_KEY: "sk-test-not-real",
      GOOGLE_GENERATIVE_AI_API_KEY: "test-not-real",
      AI_CHAT_MODEL: result.models.chatModel,
    });
    const model = resolveLanguageModel(config.chatModel, config, {
      fetch: fakeFetch,
    });
    if (typeof model === "string") throw new Error("expected a model object");
    await expect(
      model.doGenerate({
        prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
      }),
    ).rejects.toThrow("fake refusal");
    expect(hosts).toEqual(["generativelanguage.googleapis.com"]);
  });
});
