export interface PageText {
  pageNumber: number;
  text: string;
}

export interface ChunkResult {
  chunkIndex: number;
  content: string;
  tokenCount: number;
  pageNumber: number;
  heading?: string;
}

export interface ChunkOptions {
  targetChars?: number;
  overlapChars?: number;
  contextPrefix?: string;
}

const DEFAULT_TARGET_CHARS = 1800; // ~450-500 tokens
const DEFAULT_OVERLAP_CHARS = 240; // ~60 tokens

export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

function detectHeading(paragraph: string): string | undefined {
  const firstLine = paragraph.split("\n")[0]?.trim() ?? "";
  if (
    firstLine.length >= 3 &&
    firstLine.length <= 90 &&
    !firstLine.endsWith(".") &&
    (/^#+\s+/.test(firstLine) ||
      /^[A-Z0-9][A-Za-z0-9\s\-:&/]{2,80}$/.test(firstLine))
  ) {
    return firstLine.replace(/^#+\s+/, "");
  }
  return undefined;
}

// Sentence boundaries come from ICU (closing quotes, brackets, decimals,
// Arabic ؟ and ۔). Clause marks are the fallback for one long sentence;
// Arabic ، ؛ often run on without a space, Latin ones need one.
const SENTENCES = new Intl.Segmenter(undefined, { granularity: "sentence" });
const CLAUSE_BREAKS = new Set(["،", "؛", ",", ";", ":"]);
const ARABIC_CLAUSE_BREAKS = new Set(["،", "؛"]);

function isHighSurrogate(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 0xd800 && code <= 0xdbff;
}

/** Context read past a window, so a boundary at its edge can be trusted. */
const LOOKAHEAD_CHARS = 64;

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);

/**
 * The end of the last whole sentence within window[0, maxChars), or -1.
 * `complete` says the window reaches the end of the text.
 */
function lastSentenceEnd(
  window: string,
  maxChars: number,
  complete: boolean,
): number {
  let cut = -1;
  for (const { index, segment } of SENTENCES.segment(window)) {
    // A segment carries its trailing spaces; the piece is trimmed of them.
    const end = index + segment.trimEnd().length;
    if (end > maxChars) break;
    // The window's own end is a boundary only if the text ends there.
    if (index + segment.length === window.length && !complete) break;
    if (end > 0) cut = end;
  }
  return cut;
}

/** The cut after the last break in text[from, maxChars), or -1. */
function lastBreak(
  text: string,
  maxChars: number,
  from: number,
  isBreak: (ch: string, next: string | undefined) => boolean,
): number {
  for (let i = maxChars - 1; i >= from; i--) {
    if (isBreak(text[i] ?? "", text[i + 1])) return i + 1;
  }
  return -1;
}

const isClauseBreak = (ch: string, next: string | undefined) =>
  CLAUSE_BREAKS.has(ch) &&
  (next === undefined || isSpace(next) || ARABIC_CLAUSE_BREAKS.has(ch));

/**
 * Where to cut text[start, end) so the piece fits maxChars: after the last
 * whole sentence that fits, else (one sentence longer than the window) at the
 * last clause break or space past half the window, else a hard cut. Reads at
 * most 2 * maxChars + LOOKAHEAD_CHARS characters, however long the text.
 */
function findCut(
  text: string,
  start: number,
  end: number,
  maxChars: number,
): number {
  let to = Math.min(end, start + maxChars * 2);
  // Past any spaces and into the next word, within a fixed lookahead.
  const stop = Math.min(end, to + LOOKAHEAD_CHARS);
  while (to < stop && isSpace(text[to])) to++;
  while (to < stop && !isSpace(text[to])) to++;
  const window = text.slice(start, to);

  const half = Math.floor(maxChars / 2);
  let cut = lastSentenceEnd(window, maxChars, to === end);
  if (cut <= 0) cut = lastBreak(window, maxChars, half, isClauseBreak);
  if (cut < 0) cut = lastBreak(window, maxChars, half, (ch) => isSpace(ch));
  if (cut < 0) {
    cut = maxChars;
    // Never split a surrogate pair.
    if (isHighSurrogate(window, cut - 1) && cut > 1) cut--;
  }
  return start + cut;
}

/** The end of text, shorter than maxChars, from a word start ("" if none). */
function overlapTail(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length < maxChars) return text;
  const window = text.slice(-maxChars);
  const wordGap = window.search(/\s/);
  return wordGap < 0 ? "" : window.slice(wordGap).trim();
}

/**
 * Splits text into pieces of at most maxChars so no chunk can exceed the
 * embedding input limit, however the text is laid out. `lead` (the overlap
 * from the previous chunk) goes in front of the first piece, and each next
 * piece repeats the end of the one before. Overlap is only ever a prefix: it
 * never takes part in choosing a cut, so it never becomes a piece itself.
 * Linear in the text length: each cut reads a bounded window at an index.
 */
export function splitOversized(
  text: string,
  maxChars: number,
  overlapChars = 0,
  lead = "",
): string[] {
  const limit = Math.max(1, Math.floor(maxChars));
  let pos = 0;
  let end = text.length;
  while (pos < end && isSpace(text[pos])) pos++;
  while (end > pos && isSpace(text[end - 1])) end--;
  if (pos === end) return [];
  if (end - pos <= limit) {
    const body = text.slice(pos, end);
    const whole = (lead ? `${lead}\n\n${body}` : body).trim();
    if (whole.length <= limit) return [whole];
  }

  // Overlap stays under half the limit, so every piece has room to advance.
  const room = Math.max(0, Math.min(overlapChars, Math.floor(limit / 2) - 2));
  const pieces: string[] = [];
  let prefix = overlapTail(lead, room);
  let separator = "\n\n";
  while (pos < end) {
    // The space left beside the prefix this piece actually carries.
    const space = prefix ? limit - prefix.length - separator.length : limit;
    const cut = end - pos <= space ? end : findCut(text, pos, end, space);
    const part = text.slice(pos, cut).trim();
    if (part) {
      pieces.push(prefix ? `${prefix}${separator}${part}` : part);
      prefix = overlapTail(part, room);
      separator = " ";
    }
    pos = cut;
    while (pos < end && isSpace(text[pos])) pos++;
  }
  return pieces;
}

export function chunkPages(
  pages: PageText[],
  options: ChunkOptions = {},
): ChunkResult[] {
  const targetChars = options.targetChars ?? DEFAULT_TARGET_CHARS;
  const overlapChars = options.overlapChars ?? DEFAULT_OVERLAP_CHARS;
  const prefix = options.contextPrefix ? `${options.contextPrefix}\n\n` : "";

  const results: ChunkResult[] = [];
  let chunkIndex = 0;
  let currentHeading: string | undefined;

  for (const page of pages) {
    const cleaned = page.text.replace(/\r\n/g, "\n").trim();
    if (!cleaned) continue;

    const paragraphs = cleaned
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);

    // The overlap from the previous chunk, kept apart from the new text.
    let lead = "";
    let body = "";
    let bufferHeading = currentHeading;

    const flush = () => {
      const pieces = splitOversized(body, targetChars, overlapChars, lead);
      for (const piece of pieces) {
        const content = prefix ? `${prefix}${piece}` : piece;
        results.push({
          chunkIndex: chunkIndex++,
          content,
          tokenCount: estimateTokens(content),
          pageNumber: page.pageNumber,
          heading: bufferHeading,
        });
      }
    };

    for (const para of paragraphs) {
      const foundHeading = detectHeading(para);
      if (foundHeading) {
        currentHeading = foundHeading;
      }

      const buffer = lead ? `${lead}\n\n${body}` : body;
      if (buffer.length + para.length + 2 > targetChars && body.length > 0) {
        flush();
        lead = buffer.slice(Math.max(0, buffer.length - overlapChars));
        body = para;
        bufferHeading = currentHeading;
      } else {
        body = body ? `${body}\n\n${para}` : para;
        bufferHeading ??= currentHeading;
      }
    }

    flush();
  }

  return results;
}

/**
 * Chunk-context experiment (#623): whether chunks are embedded with their
 * document title and section heading in front. Off unless
 * `KNOWLEDGE_CHUNK_CONTEXT=true`; kept off until a live eval meets the target
 * (dialect grounding +3 points, no slice down more than 2).
 */
export const isChunkContextEnabled = (
  source: Readonly<Record<string, string | undefined>> = process.env,
) => source.KNOWLEDGE_CHUNK_CONTEXT?.trim().toLowerCase() === "true";

/** Whether a source's vectors were embedded with chunk context (#623). */
export function hasChunkContextMark(
  metadata: Record<string, unknown> | null | undefined,
): boolean {
  return metadata?.chunkContext === true;
}

/**
 * The text a chunk is embedded as: its content, prefixed with the document
 * title and section heading when the experiment is on. Only the vector
 * changes; the stored chunk (and what the model is shown) stays the content.
 * A file extension is dropped from the title; a heading the content already
 * starts with, or one equal to the title, is not repeated.
 */
export function chunkEmbeddingText(
  content: string,
  context: { title?: string | null; heading?: string | null },
  enabled: boolean = isChunkContextEnabled(),
): string {
  if (!enabled) return content;
  const title = context.title
    ?.trim()
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .trim();
  const heading = context.heading?.trim();
  const lines: string[] = [];
  if (title) lines.push(title);
  if (heading && heading !== title && !content.trimStart().startsWith(heading))
    lines.push(heading);
  return lines.length === 0 ? content : `${lines.join("\n")}\n\n${content}`;
}
