import { sql } from "@workspace/db";
import { message } from "@workspace/db/schema";

import type { RetrievalOutput } from "../retrieval/retrieval-service";

/** Why any of a reply's searches went without embeddings, on its message. */
export const DEGRADED_METADATA_KEY = "degraded";

/** The mark, for `message.metadata` and the retrieval span (#982). */
export function degradedMetadata(
  retrieval: Pick<RetrievalOutput, "partDegraded">,
): Record<string, string> {
  return retrieval.partDegraded
    ? { [DEGRADED_METADATA_KEY]: retrieval.partDegraded }
    : {};
}

/**
 * A refusal that says something about the knowledge base: one made while
 * embeddings were down does not (#982).
 */
export const isKnowledgeRefusal = sql`(${message.isRefusal} and ${message.metadata}->>'degraded' is null)`;
