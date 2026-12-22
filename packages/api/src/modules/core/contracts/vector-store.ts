import * as z from "zod";

import { workspaceIdSchema } from "./errors";

export const vectorPayloadSchema = z.object({
  workspaceId: workspaceIdSchema,
  agentId: z.string().min(1),
  sourceId: z.string().min(1),
  chunkId: z.string().min(1),
  pageNumber: z.number().int().positive().optional(),
  heading: z.string().optional(),
  content: z.string().min(1),
  createdAt: z.string().min(1),
});

export const vectorPointSchema = z.object({
  id: z.string().min(1),
  vector: z.array(z.number()).min(1),
  payload: vectorPayloadSchema,
});

export const vectorSearchQuerySchema = z.object({
  workspaceId: workspaceIdSchema,
  agentId: z.string().min(1),
  denseVector: z.array(z.number()).min(1),
  queryText: z.string().optional(),
  sourceIds: z.array(z.string().min(1)).optional(),
  /** Only sources embedded with this model are compared with the query. */
  embeddingModel: z.string().min(1).optional(),
  limit: z.number().int().positive().max(50),
  scoreThreshold: z.number().min(0).max(1),
});

/** Full-text search alone, when the question has no vector (#982). */
export const textSearchQuerySchema = vectorSearchQuerySchema
  .pick({
    workspaceId: true,
    agentId: true,
    sourceIds: true,
    limit: true,
    scoreThreshold: true,
  })
  .extend({ queryText: z.string() });

export const vectorSearchResultSchema = z.object({
  chunkId: z.string().min(1),
  score: z.number(),
  denseScore: z.number().optional(),
  content: z.string(),
  pageNumber: z.number().int().positive().optional(),
  heading: z.string().optional(),
  sourceId: z.string().min(1),
  sourceName: z.string().optional(),
  /** ISO date of the source's content: its last re-sync, else creation (#939). */
  sourceDate: z.string().optional(),
});

export type VectorPoint = z.infer<typeof vectorPointSchema>;
export type VectorSearchQuery = z.infer<typeof vectorSearchQuerySchema>;
export type TextSearchQuery = z.infer<typeof textSearchQuerySchema>;
export type VectorSearchResult = z.infer<typeof vectorSearchResultSchema>;

export interface IVectorStore {
  upsert(workspaceId: string, points: VectorPoint[]): Promise<void>;
  search(query: VectorSearchQuery): Promise<VectorSearchResult[]>;
  /** Only chunks strong enough to ground an answer without a vector (#982). */
  searchText(query: TextSearchQuery): Promise<VectorSearchResult[]>;
  deleteBySource(workspaceId: string, sourceId: string): Promise<void>;
  deleteByWorkspace(workspaceId: string): Promise<void>;
}
