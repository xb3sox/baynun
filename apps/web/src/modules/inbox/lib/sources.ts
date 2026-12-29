import * as z from "zod";

import { isAppointmentNotice } from "./state";

export interface AnswerSource {
  key: string;
  /** The number the reader hears: "Source 2: Delivery policy". */
  index: number;
  /** Null when the source was deleted and only its passage is left. */
  name: string | null;
  quote: string | null;
  page: number | null;
  /** A cited web page. */
  url: string | null;
}

interface AnswerMessage {
  senderType: string;
  metadata: unknown;
  sources?: readonly {
    id: string;
    citationIndex: number;
    sourceName: string | null;
    quotedContent: string;
    pageNumber: number | null;
  }[];
}

/**
 * What is stored as the source of an AI answer (#1058): the quoted passages,
 * then the web pages it cites (`metadata.webSources`). Empty when nothing is
 * stored, null when the message is not an AI answer. Never a guess.
 */
export function answerSourcesOf(message: AnswerMessage): AnswerSource[] | null {
  if (message.senderType !== "agent" || isAppointmentNotice(message.metadata)) {
    return null;
  }
  const passages = (message.sources ?? []).map((source) => ({
    key: source.id,
    index: source.citationIndex,
    name: source.sourceName,
    quote: source.quotedContent,
    page: source.pageNumber,
    url: null,
  }));
  const last = Math.max(0, ...passages.map((source) => source.index));
  const pages = webPagesOf(message.metadata).map((page, position) => ({
    key: page.url,
    index: last + position + 1,
    name: page.title || new URL(page.url).hostname,
    quote: null,
    page: null,
    url: page.url,
  }));
  return [...passages, ...pages];
}

/** One cited page, as the chat service stores it. */
const webSourceSchema = z.object({
  // The page is linked, so only web addresses.
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().trim().catch(""),
});
const webSourcesSchema = z.object({ webSources: z.array(z.unknown()) });

function webPagesOf(metadata: unknown): z.infer<typeof webSourceSchema>[] {
  const stored = webSourcesSchema.safeParse(metadata);
  if (!stored.success) return [];
  return stored.data.webSources.flatMap((entry) => {
    const page = webSourceSchema.safeParse(entry);
    return page.success ? [page.data] : [];
  });
}
