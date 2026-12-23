import * as z from "zod";

import { workspaceIdSchema } from "./errors";

export const generateEmbeddingInputSchema = z.object({
  workspaceId: workspaceIdSchema,
  texts: z.array(z.string().min(1)).min(1),
  model: z.string().min(1).optional(),
  dimensions: z.number().int().positive().optional(),
  /**
   * Give up after this time, for a caller that has a fallback (#982); one
   * quick retry fits inside it.
   * Unset: the provider's own timeout and retries.
   */
  timeoutMs: z.number().int().positive().optional(),
});

export const embeddingResultSchema = z.object({
  embedding: z.array(z.number()),
  tokenCount: z.number().int().nonnegative(),
});

export const generateEmbeddingOutputSchema = z.object({
  embeddings: z.array(embeddingResultSchema),
  model: z.string().min(1),
  totalTokens: z.number().int().nonnegative(),
});

export type GenerateEmbeddingInput = z.infer<
  typeof generateEmbeddingInputSchema
>;
export type EmbeddingResult = z.infer<typeof embeddingResultSchema>;
export type GenerateEmbeddingOutput = z.infer<
  typeof generateEmbeddingOutputSchema
>;

export interface IEmbeddingProvider {
  generateEmbeddings(
    input: GenerateEmbeddingInput,
  ): Promise<GenerateEmbeddingOutput>;
  getDimensions(): number;
}
