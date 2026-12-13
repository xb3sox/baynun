/**
 * What the knowledge API accepts. The router validates against these and the
 * web app checks files with the same values, so a file the UI lets through is
 * never rejected for its type or size.
 */
export const KNOWLEDGE_MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Pasted text, Q&A JSON and any other inline content, in characters. */
export const KNOWLEDGE_MAX_INLINE_CHARS = 500_000;

export const KNOWLEDGE_MAX_NAME_CHARS = 255;

/**
 * Question plus answer, in characters, for one Q&A pair. A pair is stored as a
 * single chunk and the edit form reads it back from there, so a longer pair is
 * refused rather than cut.
 */
export const KNOWLEDGE_QA_MAX_PAIR_CHARS = 7500;

/** Data rows (header excluded) one CSV or XLSX upload may hold, all sheets. */
export const KNOWLEDGE_MAX_TABLE_ROWS = 5000;

/** Excel workbooks (.xlsx); read one chunk per row, like CSV. */
export const KNOWLEDGE_XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const KNOWLEDGE_UPLOAD_TYPES = [
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  KNOWLEDGE_XLSX_CONTENT_TYPE,
  "application/json",
] as const;

export type KnowledgeUploadType = (typeof KNOWLEDGE_UPLOAD_TYPES)[number];

/**
 * File extensions for each upload type. Browsers report a wrong or empty MIME
 * type for .md and .csv (Windows says text/csv files are
 * application/vnd.ms-excel), so the extension decides.
 */
export const KNOWLEDGE_UPLOAD_EXTENSIONS: Record<
  KnowledgeUploadType,
  readonly string[]
> = {
  "application/pdf": [".pdf"],
  "text/plain": [".txt"],
  "text/markdown": [".md", ".markdown"],
  "text/csv": [".csv"],
  [KNOWLEDGE_XLSX_CONTENT_TYPE]: [".xlsx"],
  "application/json": [".json"],
};

/** Longest help center item address (#520), in characters. */
export const HELP_ARTICLE_SLUG_MAX_CHARS = 80;

/**
 * A help center item's address: words of letters (Arabic included) and
 * digits joined by single hyphens. Slugs are stored lowercased.
 */
export const HELP_ARTICLE_SLUG_PATTERN = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;

/** Longest help center search, in characters. */
export const HELP_SEARCH_MAX_CHARS = 200;
