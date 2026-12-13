import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Worker } from "node:worker_threads";
import * as z from "zod";

import {
  KNOWLEDGE_MAX_TABLE_ROWS,
  KNOWLEDGE_QA_MAX_PAIR_CHARS,
  KNOWLEDGE_XLSX_CONTENT_TYPE,
} from "@workspace/shared/constants";
import { env as storageEnv } from "@workspace/storage/env";

import {
  assertWorkspaceId,
  parseDocumentInputSchema,
  ParserDecompressionBombError,
  ParserTableRowLimitError,
  ParserTimeoutError,
  ParserUnsupportedFormatError,
} from "../core/contracts";
import { chunkPages } from "./chunker";

import type {
  IDocumentParser,
  ParseDocumentInput,
  ParseDocumentOutput,
} from "../core/contracts";

const MAX_COMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_UNCOMPRESSED_TEXT_BYTES = 50 * 1024 * 1024;
const PARSE_TIMEOUT_MS = 60_000;
/** Heap cap for a parser worker: a hostile file crashes the thread, not us. */
const PARSER_WORKER_MAX_HEAP_MB = 256;
const JSON_RECORDS_PER_CHUNK = 10;
const MAX_STRUCTURED_CHUNK_CHARS = 4000;
/** Row × column slots a table may be padded to (as in xlsx-parse-worker.mjs). */
const MAX_TABLE_SLOTS = 2_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isQaItem(
  value: unknown,
): value is { question: unknown; answer: unknown } {
  return (
    isRecord(value) &&
    "question" in value &&
    "answer" in value &&
    value.question !== undefined &&
    value.question !== null &&
    value.answer !== undefined &&
    value.answer !== null
  );
}

function formatJsonValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  return "";
}

function decodeUtf8WithLimit(buffer: Buffer): string {
  const text = buffer.toString("utf8").replaceAll("\x00", "");
  if (Buffer.byteLength(text, "utf8") > MAX_UNCOMPRESSED_TEXT_BYTES) {
    throw new ParserDecompressionBombError();
  }
  return text;
}

function parseCsvRows(rawText: string): string[][] {
  const cleanText = rawText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i] ?? "";
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if (ch === "\r" && next === "\n") {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }

  return rows;
}

function escapeMarkdownTableCell(value: string): string {
  return value.replaceAll("|", "\\|").replace(/\r?\n/g, " ");
}

/**
 * `[...parts].join("").slice(0, maxChars)`, without building the full string.
 * A row's header and cells can be far longer than its chunk (a crafted
 * workbook repeats one large shared string in every row), and a slice of the
 * full string would keep all of it alive behind each chunk. Parts are read
 * lazily, so the ones past the cap are never built.
 */
function joinWithin(parts: Iterable<string>, maxChars: number): string {
  const kept: string[] = [];
  let room = maxChars;
  for (const part of parts) {
    if (room <= 0) break;
    const piece = part.length > room ? part.slice(0, room) : part;
    kept.push(piece);
    room -= piece.length;
  }
  return kept.join("");
}

/**
 * A row's chunk text: `<prefix><n>: <header>: <cell> | …`.
 * @yields The text in order, one header, cell or separator at a time.
 */
function* rowContentParts(
  prefix: string,
  rowNum: number,
  headers: readonly string[],
  row: readonly string[],
): Generator<string> {
  yield prefix;
  yield `${rowNum}: `;
  for (const [colIdx, header] of headers.entries()) {
    if (colIdx > 0) yield " | ";
    yield header;
    yield ": ";
    yield row[colIdx] ?? "";
  }
}

/**
 * A row as a markdown table under `top` (the header and separator lines).
 * @yields The markdown in order, one escaped cell or separator at a time.
 */
function* rowMarkdownParts(
  top: string,
  width: number,
  row: readonly string[],
): Generator<string> {
  yield top;
  yield "\n| ";
  for (let colIdx = 0; colIdx < width; colIdx++) {
    if (colIdx > 0) yield " | ";
    yield escapeMarkdownTableCell(row[colIdx] ?? "");
  }
  yield " |";
}

interface TableChunk {
  content: string;
  pageNumber: number;
  heading: string;
  tableMarkdown: string;
  metadata: Record<string, unknown>;
}

/**
 * One chunk per data row (the first row is the header), so a question about
 * one product or price matches that row alone. Each chunk repeats the headers
 * so the row reads on its own. `sheet` names the XLSX sheet the rows are from.
 * A chunk's content and markdown are each cut to MAX_STRUCTURED_CHUNK_CHARS,
 * so what every chunk keeps is bounded however long its header and cells are.
 */
function parseTableChunks(
  rows: string[][],
  filename: string,
  options: { sheet?: string; pageNumber?: number; firstIndex?: number } = {},
): TableChunk[] {
  if (rows.length === 0) {
    return [];
  }

  const pageNumber = options.pageNumber ?? 1;
  const firstIndex = options.firstIndex ?? 0;
  const label = options.sheet ? `${filename} › ${options.sheet}` : filename;
  const sheetMeta = options.sheet ? { sheet: options.sheet } : {};
  const headers = tableHeaders(rows);
  const dataRows = rows.slice(1);
  const mdTop = tableMarkdownTop(headers);

  if (dataRows.length === 0) {
    const content = joinWithin(
      headerListParts(headers),
      MAX_STRUCTURED_CHUNK_CHARS,
    );
    return [
      {
        content,
        pageNumber,
        heading: `${label} (headers)`,
        tableMarkdown: mdTop,
        metadata: {
          chunkIndex: firstIndex,
          tokenCount: Math.max(1, Math.ceil(content.length / 4)),
          filename,
          ...sheetMeta,
          rowStart: 0,
          rowEnd: 0,
          headers,
        },
      },
    ];
  }

  const prefix = options.sheet ? `${options.sheet} row ` : "Row ";
  return dataRows.map((row, idx) => {
    const rowNum = idx + 1;
    const content = joinWithin(
      rowContentParts(prefix, rowNum, headers, row),
      MAX_STRUCTURED_CHUNK_CHARS,
    );
    return {
      content,
      pageNumber,
      heading: `${label} (row ${rowNum})`,
      tableMarkdown: joinWithin(
        rowMarkdownParts(mdTop, headers.length, row),
        MAX_STRUCTURED_CHUNK_CHARS,
      ),
      metadata: {
        chunkIndex: firstIndex + idx,
        tokenCount: Math.max(1, Math.ceil(content.length / 4)),
        filename,
        ...sheetMeta,
        rowStart: rowNum,
        rowEnd: rowNum,
        headers,
      },
    };
  });
}

/** Refuses a table upload with more data rows (headers excluded) than the cap. */
function assertTableRowLimit(tables: readonly (readonly string[][])[]) {
  const dataRows = tables.reduce(
    (total, rows) => total + Math.max(0, rows.length - 1),
    0,
  );
  if (dataRows > KNOWLEDGE_MAX_TABLE_ROWS) {
    throw new ParserTableRowLimitError(KNOWLEDGE_MAX_TABLE_ROWS);
  }
}

function tableWidth(rows: readonly (readonly string[])[]): number {
  return rows.reduce((max, row) => Math.max(max, row.length), 0);
}

/** The header row padded to the widest row; a blank header is `Column_<n>`. */
function tableHeaders(rows: readonly (readonly string[])[]): string[] {
  const baseHeaders = rows[0] ?? [];
  return Array.from(
    { length: tableWidth(rows) },
    (_, idx) => baseHeaders[idx] || `Column_${idx + 1}`,
  );
}

/**
 * A headers-only table's chunk text: `Headers: <header> | …`.
 * @yields The text in order, one header or separator at a time.
 */
function* headerListParts(headers: readonly string[]): Generator<string> {
  yield "Headers: ";
  for (const [colIdx, header] of headers.entries()) {
    if (colIdx > 0) yield " | ";
    yield header;
  }
}

/**
 * A table's markdown header and separator lines.
 * @yields The markdown in order, one escaped header or separator at a time.
 */
function* markdownTopParts(headers: readonly string[]): Generator<string> {
  yield "| ";
  for (const [colIdx, header] of headers.entries()) {
    if (colIdx > 0) yield " | ";
    yield escapeMarkdownTableCell(header);
  }
  yield " |\n| ";
  for (let colIdx = 0; colIdx < headers.length; colIdx++) {
    if (colIdx > 0) yield " | ";
    yield "---";
  }
  yield " |";
}

/**
 * The header and separator lines every chunk's markdown starts with, cut to
 * MAX_STRUCTURED_CHUNK_CHARS: no chunk keeps more of them than that.
 */
function tableMarkdownTop(headers: readonly string[]): string {
  return joinWithin(markdownTopParts(headers), MAX_STRUCTURED_CHUNK_CHARS);
}

/** The length `joinWithin(parts, maxChars)` returns, without building it. */
function lengthWithin(parts: Iterable<string>, maxChars: number): number {
  let length = 0;
  for (const part of parts) {
    length += part.length;
    if (length >= maxChars) return maxChars;
  }
  return length;
}

/**
 * What a cell costs the parent: its UTF-8 size, but at least 2 bytes per
 * UTF-16 code unit (one non-Latin-1 character, such as any Arabic letter,
 * makes the whole string UTF-16). The XLSX worker counts its output the same.
 */
function tableTextBytes(cells: readonly string[]): number {
  return cells.reduce(
    (total, cell) =>
      total + Math.max(Buffer.byteLength(cell, "utf8"), cell.length * 2),
    0,
  );
}

/**
 * Refuses a CSV table before its chunks are built when they would expand past
 * the parser's output budget. Each row's chunk repeats the whole header row,
 * padded to the widest row, so a 1 MB CSV with a 1 MiB header and 300 rows
 * would otherwise build 300 copies of it. Same limits and error as the XLSX
 * worker: row × column slots, then bytes against the 50 MiB budget. Bytes are
 * every cell and, per data row, the header again (as the worker counts it)
 * plus the text that row's chunk keeps: its heading, content and markdown as
 * parseTableChunks builds them (cut to MAX_STRUCTURED_CHUNK_CHARS each), at 2
 * bytes per character. A headers-only table builds one chunk, cut the same way.
 */
function assertTableOutputBudget(
  rows: readonly (readonly string[])[],
  filename: string,
): void {
  const width = tableWidth(rows);
  if (rows.length * width > MAX_TABLE_SLOTS) {
    throw new ParserDecompressionBombError();
  }
  const headers = tableHeaders(rows);
  const headerBytes = tableTextBytes(headers);
  const mdTop = tableMarkdownTop(headers);
  let bytes = headerBytes;
  for (const [idx, row] of rows.slice(1).entries()) {
    if (bytes > MAX_UNCOMPRESSED_TEXT_BYTES) break;
    const rowNum = idx + 1;
    const chunkChars =
      `${filename} (row ${rowNum})`.length +
      lengthWithin(
        rowContentParts("Row ", rowNum, headers, row),
        MAX_STRUCTURED_CHUNK_CHARS,
      ) +
      lengthWithin(
        rowMarkdownParts(mdTop, width, row),
        MAX_STRUCTURED_CHUNK_CHARS,
      );
    bytes += headerBytes + tableTextBytes(row) + chunkChars * 2;
  }
  if (bytes > MAX_UNCOMPRESSED_TEXT_BYTES) {
    throw new ParserDecompressionBombError();
  }
}

function parseXlsxChunks(sheets: readonly XlsxSheet[], filename: string) {
  assertTableRowLimit(sheets.map((sheet) => sheet.rows));
  const chunks: TableChunk[] = [];
  let tables = 0;
  const textParts: string[] = [];
  for (const [index, sheet] of sheets.entries()) {
    if (sheet.rows.length === 0) continue;
    tables += 1;
    textParts.push(
      `# ${sheet.name}\n${sheet.rows.map((row) => row.join(", ")).join("\n")}`,
    );
    chunks.push(
      ...parseTableChunks(sheet.rows, filename, {
        sheet: sheet.name,
        pageNumber: index + 1,
        firstIndex: chunks.length,
      }),
    );
  }
  return {
    text: textParts.join("\n\n"),
    totalPages: Math.max(1, sheets.length),
    extractedTablesCount: tables,
    chunks,
  };
}

const QA_CHUNK_PATTERN = /^Question: ([\s\S]*?)\nAnswer: ([\s\S]*)$/;

/**
 * A stored Q&A chunk back as its pair (the form edits a set from these). The
 * inverse of the `Question: …\nAnswer: …` content written below.
 */
export function parseQaChunkContent(
  content: string,
): { question: string; answer: string } | null {
  const match = QA_CHUNK_PATTERN.exec(content);
  if (!match) return null;
  return { question: match[1] ?? "", answer: match[2] ?? "" };
}

function parseJsonOrQaChunks(
  rawText: string,
  filename: string,
  expectedFormat?: "qa" | "json",
) {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText.replace(/^\uFEFF/, ""));
  } catch {
    throw new ParserUnsupportedFormatError("Invalid JSON document");
  }

  let items: unknown[];
  if (Array.isArray(parsedJson)) {
    items = parsedJson;
  } else if (isRecord(parsedJson) && Array.isArray(parsedJson.items)) {
    items = parsedJson.items;
  } else if (isRecord(parsedJson) && Array.isArray(parsedJson.pairs)) {
    items = parsedJson.pairs;
  } else {
    items = [parsedJson];
  }

  if (items.length === 0) {
    return { chunks: [], extractedTablesCount: 0 };
  }

  const qaItems = items.filter(isQaItem);
  if (
    expectedFormat === "qa" &&
    (qaItems.length === 0 || qaItems.length !== items.length)
  ) {
    throw new ParserUnsupportedFormatError(
      "Invalid Q&A JSON format; each item must include question and answer",
    );
  }

  if (qaItems.length > 0 && qaItems.length === items.length) {
    const chunks = qaItems
      .map((item, idx) => {
        // One line, so a question can never hold the "\nAnswer: " separator.
        const q = formatJsonValue(item.question).replace(/\s+/g, " ").trim();
        const a = formatJsonValue(item.answer).trim();
        if (!q && !a) return null;
        // A Q&A set is edited from its chunks, so a pair is never cut.
        if (
          expectedFormat === "qa" &&
          q.length + a.length > KNOWLEDGE_QA_MAX_PAIR_CHARS
        ) {
          throw new ParserUnsupportedFormatError(
            `Invalid Q&A JSON format; a question and its answer may hold at most ${KNOWLEDGE_QA_MAX_PAIR_CHARS} characters`,
          );
        }
        const content = `Question: ${q}\nAnswer: ${a}`.slice(
          0,
          MAX_STRUCTURED_CHUNK_CHARS * 2,
        );
        return {
          content,
          pageNumber: 1,
          heading: q.slice(0, 120) || filename,
          metadata: {
            chunkIndex: idx,
            tokenCount: Math.max(1, Math.ceil(content.length / 4)),
            filename,
            format: "qa",
          },
        };
      })
      .filter((c): c is NonNullable<typeof c> => c !== null);

    return { chunks, extractedTablesCount: 0 };
  }

  const chunks: Array<{
    content: string;
    pageNumber: number;
    heading: string;
    metadata: Record<string, unknown>;
  }> = [];

  let batchLines: string[] = [];
  let batchStart = 1;
  let batchChars = 0;

  const flushBatch = (endRec: number) => {
    if (batchLines.length === 0) return;
    const content = batchLines.join("\n");
    chunks.push({
      content,
      pageNumber: 1,
      heading: `${filename} (records ${batchStart}-${endRec})`,
      metadata: {
        chunkIndex: chunks.length,
        tokenCount: Math.max(1, Math.ceil(content.length / 4)),
        filename,
        format: "json",
      },
    });
    batchLines = [];
    batchChars = 0;
  };

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const recNum = idx + 1;
    const rawLine = isRecord(item)
      ? `Record ${recNum}: ${Object.entries(item)
          .map(([k, v]) => `${k}: ${formatJsonValue(v)}`)
          .join(" | ")}`
      : `Record ${recNum}: ${formatJsonValue(item)}`;
    const line = rawLine.slice(0, MAX_STRUCTURED_CHUNK_CHARS);

    if (
      batchLines.length > 0 &&
      (batchLines.length >= JSON_RECORDS_PER_CHUNK ||
        batchChars + line.length + 1 > MAX_STRUCTURED_CHUNK_CHARS)
    ) {
      flushBatch(recNum - 1);
      batchStart = recNum;
    }

    batchLines.push(line);
    batchChars += line.length + 1;
  }

  flushBatch(items.length);

  return {
    chunks,
    extractedTablesCount: items.every(isRecord) ? 1 : 0,
  };
}

export function hasPdfMagicBytes(buffer: Buffer): boolean {
  return buffer.subarray(0, 5).toString("ascii") === "%PDF-";
}

function isPrivateV4Octets(a: number, b: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isPrivateOrLoopbackIp(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === "::1" || normalized === "::") return true;
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(normalized)) return true;

  const v4HexMatch = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(
    normalized,
  );
  if (v4HexMatch) {
    const hi = Number.parseInt(v4HexMatch[1] ?? "0", 16);
    return isPrivateV4Octets((hi >> 8) & 0xff, hi & 0xff);
  }

  const v4 = normalized.startsWith("::ffff:")
    ? normalized.slice(7)
    : normalized;
  const parts = v4.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
    return false;
  }
  return isPrivateV4Octets(parts[0] ?? 0, parts[1] ?? 0);
}

export async function assertSafeStorageUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Invalid storageUrl");
  }

  let allowedS3Origin: string | null = null;
  try {
    allowedS3Origin = new URL(storageEnv.S3_ENDPOINT).origin;
  } catch {
    allowedS3Origin = null;
  }

  if (allowedS3Origin && url.origin === allowedS3Origin) {
    return url;
  }

  if (url.protocol !== "https:") {
    throw new Error("Untrusted storageUrl protocol; HTTPS required");
  }

  const rawHost = url.hostname.toLowerCase();
  const hostname =
    rawHost.startsWith("[") && rawHost.endsWith("]")
      ? rawHost.slice(1, -1)
      : rawHost;

  if (hostname === "localhost" || hostname.endsWith(".local")) {
    throw new Error("Blocked private storageUrl hostname");
  }

  if (isIP(hostname) !== 0) {
    if (isPrivateOrLoopbackIp(hostname)) {
      throw new Error("Blocked private storageUrl IP address");
    }
    return url;
  }

  const resolved = await lookup(hostname, { all: true });
  if (
    resolved.length === 0 ||
    resolved.some((entry) => isPrivateOrLoopbackIp(entry.address))
  ) {
    throw new Error("Blocked storageUrl resolving to private IP address");
  }

  return url;
}

async function readStreamWithLimit(
  res: Response,
  maxBytes: number,
): Promise<Buffer> {
  const contentLength = res.headers.get("content-length");
  if (contentLength) {
    const parsedLen = Number.parseInt(contentLength, 10);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      throw new ParserDecompressionBombError("File exceeds 25MB limit");
    }
  }

  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new ParserDecompressionBombError("File exceeds 25MB limit");
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ParserDecompressionBombError("File exceeds 25MB limit");
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks, totalBytes);
}

async function loadDocumentBuffer(input: ParseDocumentInput): Promise<Buffer> {
  if (input.fileBuffer) return input.fileBuffer;
  if (input.storageUrl) {
    const safeUrl = await assertSafeStorageUrl(input.storageUrl);
    const res = await fetch(safeUrl, {
      redirect: "error",
      signal: input.signal
        ? AbortSignal.any([AbortSignal.timeout(PARSE_TIMEOUT_MS), input.signal])
        : AbortSignal.timeout(PARSE_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch document from storage: ${res.status}`);
    }
    return readStreamWithLimit(res, MAX_COMPRESSED_BYTES);
  }
  throw new Error("Either fileBuffer or storageUrl is required");
}

/**
 * Runs `script` in a worker thread that is terminated on timeout or abort, so
 * a hung parse stops using CPU and memory instead of running on unobserved.
 * Resolves with the thread's first message.
 */
function runParserWorker(
  script: URL,
  workerData: Record<string, unknown>,
  options: { label: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<unknown> {
  const { signal } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ParserTimeoutError("Document parsing aborted"));
      return;
    }
    const worker = new Worker(script, {
      workerData,
      resourceLimits: { maxOldGenerationSizeMb: PARSER_WORKER_MAX_HEAP_MB },
    });
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      void worker.terminate();
      outcome();
    };
    const onAbort = () => {
      settle(() => reject(new ParserTimeoutError("Document parsing aborted")));
    };
    timer = setTimeout(() => {
      settle(() => reject(new ParserTimeoutError()));
    }, options.timeoutMs ?? PARSE_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });

    worker.once("message", (message: unknown) => {
      settle(() => resolve(message));
    });
    worker.once("error", (error) => {
      settle(() => reject(error));
    });
    worker.once("exit", (code) => {
      settle(() =>
        reject(new Error(`${options.label} parser exited with code ${code}`)),
      );
    });
  });
}

const pdfWorkerResultSchema = z.union([
  z.object({
    totalPages: z.number().int().nonnegative(),
    pages: z.array(z.string()),
  }),
  z.object({ tooLarge: z.literal(true) }),
]);

/**
 * Parses a PDF in a worker thread that is terminated on timeout or abort, so
 * a hung pdf.js stops using CPU and memory instead of running on unobserved.
 */
export async function parsePdfInWorker(
  buffer: Buffer,
  options: {
    maxPages?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    maxTextBytes?: number;
  } = {},
): Promise<{
  fullText: string;
  totalPages: number;
  pages: Array<{ pageNumber: number; text: string }>;
}> {
  const message = await runParserWorker(
    new URL("./pdf-parse-worker.mjs", import.meta.url),
    {
      // A copy: the Buffer may share a pooled ArrayBuffer.
      data: new Uint8Array(buffer),
      maxPages: options.maxPages ?? null,
      maxTextBytes: options.maxTextBytes ?? MAX_UNCOMPRESSED_TEXT_BYTES,
    },
    { label: "PDF", timeoutMs: options.timeoutMs, signal: options.signal },
  );
  const parsed = pdfWorkerResultSchema.safeParse(message);
  if (!parsed.success) {
    throw new Error("PDF parser returned an invalid result");
  }
  if ("tooLarge" in parsed.data) {
    throw new ParserDecompressionBombError();
  }
  const pages = parsed.data.pages.map((text, idx) => ({
    pageNumber: idx + 1,
    text: text.replaceAll("\x00", ""),
  }));
  return {
    fullText: pages.map((p) => p.text).join("\n\n"),
    totalPages: parsed.data.totalPages,
    pages,
  };
}

const xlsxWorkerResultSchema = z.union([
  z.object({
    sheets: z.array(
      z.object({ name: z.string(), rows: z.array(z.array(z.string())) }),
    ),
  }),
  z.object({ failure: z.enum(["invalid", "tooLarge", "tooManyRows"]) }),
]);

export interface XlsxSheet {
  name: string;
  rows: string[][];
}

/**
 * Reads every sheet of a workbook (in order, non-empty rows only) in a worker
 * thread that is terminated on timeout or abort. The reader's own inflate,
 * cell and slot limits still apply inside the thread, and the row cap and
 * output byte budget are enforced there before the rows are copied out.
 */
export async function parseXlsxInWorker(
  buffer: Buffer,
  options: { timeoutMs?: number; signal?: AbortSignal; maxBytes?: number } = {},
): Promise<XlsxSheet[]> {
  const message = await runParserWorker(
    new URL("./xlsx-parse-worker.mjs", import.meta.url),
    {
      // A copy: the Buffer may share a pooled ArrayBuffer.
      data: new Uint8Array(buffer),
      maxBytes: options.maxBytes ?? MAX_UNCOMPRESSED_TEXT_BYTES,
      maxRows: KNOWLEDGE_MAX_TABLE_ROWS,
    },
    { label: "XLSX", timeoutMs: options.timeoutMs, signal: options.signal },
  );
  const parsed = xlsxWorkerResultSchema.safeParse(message);
  if (!parsed.success) {
    throw new Error("XLSX parser returned an invalid result");
  }
  if ("failure" in parsed.data) {
    if (parsed.data.failure === "tooLarge") {
      throw new ParserDecompressionBombError();
    }
    if (parsed.data.failure === "tooManyRows") {
      throw new ParserTableRowLimitError(KNOWLEDGE_MAX_TABLE_ROWS);
    }
    throw new ParserUnsupportedFormatError("Invalid XLSX workbook");
  }
  return parsed.data.sheets;
}

function supportsDocumentContentType(contentType: string): boolean {
  return (
    contentType === "application/pdf" ||
    contentType === "text/plain" ||
    contentType === "text/markdown" ||
    contentType === "text/csv" ||
    contentType === KNOWLEDGE_XLSX_CONTENT_TYPE ||
    contentType === "application/json" ||
    contentType === "application/x-qa+json"
  );
}

/**
 * `parseTimeoutMs` is the hard limit for a PDF or XLSX parse thread (default
 * 60 s); past it the thread is terminated and the parse fails.
 */
export function createUnpdfDocumentParser(
  options: { parseTimeoutMs?: number } = {},
): IDocumentParser {
  const timeoutMs = options.parseTimeoutMs ?? PARSE_TIMEOUT_MS;
  return {
    supportsContentType: supportsDocumentContentType,
    async parse(input: ParseDocumentInput): Promise<ParseDocumentOutput> {
      const start = Date.now();
      const parsed = parseDocumentInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);

      if (!supportsDocumentContentType(parsed.contentType)) {
        throw new ParserUnsupportedFormatError(parsed.contentType);
      }

      const buffer = await loadDocumentBuffer(parsed);
      if (buffer.byteLength > MAX_COMPRESSED_BYTES) {
        throw new ParserDecompressionBombError("File exceeds 25MB limit");
      }

      const contentHash = createHash("sha256").update(buffer).digest("hex");

      if (
        parsed.contentType === "text/plain" ||
        parsed.contentType === "text/markdown"
      ) {
        const text = decodeUtf8WithLimit(buffer);
        const chunks = chunkPages([{ pageNumber: 1, text }]);
        return {
          text,
          totalPages: 1,
          extractedTablesCount: 0,
          contentHash,
          executionDurationMs: Date.now() - start,
          chunks: chunks.map((chunk) => ({
            content: chunk.content,
            pageNumber: chunk.pageNumber,
            heading: chunk.heading,
            metadata: {
              chunkIndex: chunk.chunkIndex,
              tokenCount: chunk.tokenCount,
              filename: parsed.filename,
            },
          })),
        };
      }

      if (parsed.contentType === "text/csv") {
        const text = decodeUtf8WithLimit(buffer);
        const rows = parseCsvRows(text);
        assertTableRowLimit([rows]);
        assertTableOutputBudget(rows, parsed.filename);
        const chunks = parseTableChunks(rows, parsed.filename);
        return {
          text,
          totalPages: 1,
          extractedTablesCount: chunks.length > 0 ? 1 : 0,
          contentHash,
          executionDurationMs: Date.now() - start,
          chunks,
        };
      }

      if (parsed.contentType === KNOWLEDGE_XLSX_CONTENT_TYPE) {
        const sheets = await parseXlsxInWorker(buffer, {
          timeoutMs,
          signal: parsed.signal,
        });
        const workbook = parseXlsxChunks(sheets, parsed.filename);
        return {
          ...workbook,
          contentHash,
          executionDurationMs: Date.now() - start,
        };
      }

      if (
        parsed.contentType === "application/json" ||
        parsed.contentType === "application/x-qa+json"
      ) {
        const text = decodeUtf8WithLimit(buffer);
        const jsonResult = parseJsonOrQaChunks(
          text,
          parsed.filename,
          parsed.contentType === "application/x-qa+json" ? "qa" : "json",
        );
        return {
          text,
          totalPages: 1,
          extractedTablesCount: jsonResult.extractedTablesCount,
          contentHash,
          executionDurationMs: Date.now() - start,
          chunks: jsonResult.chunks,
        };
      }

      if (!hasPdfMagicBytes(buffer)) {
        throw new ParserUnsupportedFormatError("Invalid PDF signature");
      }

      const pdfResult = await parsePdfInWorker(buffer, {
        maxPages: parsed.maxPages,
        timeoutMs,
        signal: parsed.signal,
      });
      const totalBytes = Buffer.byteLength(pdfResult.fullText, "utf8");
      if (totalBytes > MAX_UNCOMPRESSED_TEXT_BYTES) {
        throw new ParserDecompressionBombError();
      }

      const chunks = chunkPages(pdfResult.pages);
      return {
        text: pdfResult.fullText,
        totalPages: pdfResult.totalPages,
        extractedTablesCount: 0,
        contentHash,
        executionDurationMs: Date.now() - start,
        chunks: chunks.map((chunk) => ({
          content: chunk.content,
          pageNumber: chunk.pageNumber,
          heading: chunk.heading,
          metadata: {
            chunkIndex: chunk.chunkIndex,
            tokenCount: chunk.tokenCount,
            filename: parsed.filename,
          },
        })),
      };
    },
  };
}
