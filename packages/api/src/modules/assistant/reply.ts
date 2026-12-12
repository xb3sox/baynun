/**
 * The owner assistant's answer text (issue #512) as parts: plain text and
 * links to conversations. The model cites a conversation as
 * `[[conversation:<id>]]`; only ids a tool returned in this answer (so of
 * the caller's workspace) become links, and any other citation is dropped.
 * Every id any tool returned can be linked; only the sources list shown
 * under the answer is capped.
 */
import type { ConversationRef } from "./tools";

export type ReplyPart =
  | { type: "text"; text: string }
  | { type: "conversation"; conversationId: string; title: string | null };

const CITATION = /\[\[conversation:([^\]\s]{1,100})\]\]/g;
/** Longest answer text kept. */
export const REPLY_MAX_CHARS = 8000;
/** Most conversations listed as an answer's sources. */
export const MAX_SOURCE_CONVERSATIONS = 10;

export function linkReply(
  text: string,
  refs: ReadonlyMap<string, ConversationRef>,
): ReplyPart[] {
  const parts: ReplyPart[] = [];
  const pushText = (value: string) => {
    if (!value) return;
    const last = parts.at(-1);
    if (last?.type === "text") last.text += value;
    else parts.push({ type: "text", text: value });
  };
  const source = text.trim().slice(0, REPLY_MAX_CHARS);
  let cursor = 0;
  for (const match of source.matchAll(CITATION)) {
    pushText(source.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    const ref = refs.get(match[1] ?? "");
    if (ref) {
      parts.push({
        type: "conversation",
        conversationId: ref.id,
        title: ref.title,
      });
    }
  }
  pushText(source.slice(cursor));
  return parts;
}

/**
 * The conversations listed under an answer: those it cites first, in
 * order, then the others the tools returned, up to
 * MAX_SOURCE_CONVERSATIONS.
 */
export function answerSources(
  reply: readonly ReplyPart[],
  refs: ReadonlyMap<string, ConversationRef>,
): ConversationRef[] {
  const cited = reply.flatMap((part) =>
    part.type === "conversation" ? [part.conversationId] : [],
  );
  const ids = new Set([...cited, ...refs.keys()]);
  return [...ids]
    .flatMap((id) => {
      const ref = refs.get(id);
      return ref ? [ref] : [];
    })
    .slice(0, MAX_SOURCE_CONVERSATIONS);
}
