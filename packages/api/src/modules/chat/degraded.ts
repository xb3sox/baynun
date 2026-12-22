import { sql } from "@workspace/db";
import { message } from "@workspace/db/schema";

import type { RetrievalOutput } from "../retrieval/retrieval-service";

/** Why a reply's sources were found without embeddings, on its message. */
export const DEGRADED_METADATA_KEY = "degraded";

/** `message.metadata` for a reply searched without embeddings (#982). */
export function degradedMetadata(
  retrieval: Pick<RetrievalOutput, "degraded">,
): Record<string, string> {
  return retrieval.degraded
    ? { [DEGRADED_METADATA_KEY]: retrieval.degraded }
    : {};
}

/**
 * A refusal that says something about the knowledge base: one made while
 * embeddings were down does not (#982).
 */
export const isKnowledgeRefusal = sql`(${message.isRefusal} and ${message.metadata}->>'degraded' is null)`;
