// Runs in a worker thread so a slow or hostile workbook can be killed
// (terminate()) after a time budget, on top of the reader's own limits. Plain
// .mjs with no imports but node:*: it must load as-is under tsx, vitest and
// the Next.js server bundle.
//
// A minimal XLSX reader (no dependency): unzips the workbook with node:zlib
// and reads each sheet's cells as text. Only what a knowledge source needs:
// cell values in row order, shared and inline strings, sheet names. Formulas
// give their cached value; dates stay as Excel serial numbers.
import { parentPort, workerData } from "node:worker_threads";
import { inflateRawSync } from "node:zlib";

/**
 * @typedef {{ name: string, rows: string[][] }} XlsxSheet
 * @typedef {{ cells: number, slots: number, rows: number, bytes: number }} CellBudget
 * @typedef {{ maxBytes: number, maxRows: number }} OutputLimits
 * @typedef {{ method: number, compressedSize: number, localOffset: number }} ZipEntry
 * @typedef {{ tag: string, body: string }} XmlElement
 */

/** Failure codes posted back; parser.ts maps them to its domain errors. */
const INVALID = "invalid";
const TOO_LARGE = "tooLarge";
const TOO_MANY_ROWS = "tooManyRows";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const MAX_ENTRIES = 10_000;
const MAX_COLUMNS = 16_384;
/** Cells read per workbook, counted as written, not by column reference. */
const MAX_CELLS = 1_000_000;
/** Columns kept per sheet once empty columns are dropped. */
const MAX_SHEET_COLUMNS = 512;
/** Row × column slots built per workbook (what the chunker pads to). */
const MAX_TABLE_SLOTS = 2_000_000;

/**
 * @param {typeof INVALID | typeof TOO_LARGE | typeof TOO_MANY_ROWS} code
 * @returns {never}
 */
function fail(code) {
  throw Object.assign(new Error(code), { xlsxFailure: code });
}

/** @returns {never} */
function invalid() {
  return fail(INVALID);
}

/**
 * @param {Buffer} buffer
 * @returns {Map<string, ZipEntry>}
 */
function readZipDirectory(buffer) {
  const searchFrom = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= searchFrom; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) invalid();

  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) invalid();

  /** @type {Map<string, ZipEntry>} */
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buffer.length) invalid();
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) invalid();
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    entries.set(name, { method, compressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * Inflates entries while keeping the total under `budget` bytes.
 * @param {Buffer} buffer
 * @param {number} budget
 * @returns {(name: string) => string | null}
 */
function createEntryReader(buffer, budget) {
  const entries = readZipDirectory(buffer);
  let remaining = budget;

  return (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    const local = entry.localOffset;
    if (local + 30 > buffer.length) invalid();
    if (buffer.readUInt32LE(local) !== LOCAL_SIGNATURE) invalid();
    const start =
      local +
      30 +
      buffer.readUInt16LE(local + 26) +
      buffer.readUInt16LE(local + 28);
    const end = start + entry.compressedSize;
    if (end > buffer.length) invalid();
    const data = buffer.subarray(start, end);

    /** @type {Buffer} */
    let output;
    if (entry.method === 0) {
      output = data;
    } else if (entry.method === 8) {
      try {
        output = inflateRawSync(data, { maxOutputLength: remaining + 1 });
      } catch (error) {
        if (error instanceof RangeError) fail(TOO_LARGE);
        invalid();
      }
    } else {
      invalid();
    }
    if (output.length > remaining) fail(TOO_LARGE);
    remaining -= output.length;
    return output.toString("utf8");
  };
}

/** @type {Record<string, string>} */
const XML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * @param {string} value
 * @returns {string}
 */
function decodeXml(value) {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (/** @type {string} */ match, /** @type {string} */ entity) => {
      if (entity.startsWith("#x")) {
        return safeCodePoint(Number.parseInt(entity.slice(2), 16), match);
      }
      if (entity.startsWith("#")) {
        return safeCodePoint(Number.parseInt(entity.slice(1), 10), match);
      }
      return XML_ENTITIES[entity] ?? match;
    },
  );
}

/**
 * @param {number} code
 * @param {string} fallback
 * @returns {string}
 */
function safeCodePoint(code, fallback) {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : fallback;
}

/**
 * @param {string} tag
 * @param {string} name
 * @returns {string | undefined}
 */
function attribute(tag, name) {
  const match = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return match?.[1] === undefined ? undefined : decodeXml(match[1]);
}

/**
 * @param {string | undefined} char
 * @returns {boolean}
 */
function isNameEnd(char) {
  return (
    char === ">" ||
    char === "/" ||
    char === " " ||
    char === "\t" ||
    char === "\n" ||
    char === "\r"
  );
}

/**
 * Every `<name …>…</name>` (or `<name …/>`) in order, found with indexOf so
 * the scan is linear: a missing ">" or close tag throws instead of rescanning
 * the rest of the document for each open tag (a lazy regex is quadratic).
 * With `openOnly`, only the open tags are read (no body, no close tag).
 * @param {string} xml
 * @param {string} name
 * @param {boolean} [openOnly]
 * @returns {Generator<XmlElement>}
 * @yields Each element's open-tag attributes and body.
 */
function* elements(xml, name, openOnly = false) {
  const open = `<${name}`;
  const close = `</${name}>`;
  let position = 0;
  for (;;) {
    const start = xml.indexOf(open, position);
    if (start < 0) return;
    const afterName = start + open.length;
    if (!isNameEnd(xml[afterName])) {
      position = afterName;
      continue;
    }
    const tagEnd = xml.indexOf(">", afterName);
    if (tagEnd < 0) invalid();
    const selfClosing = xml[tagEnd - 1] === "/";
    const tag = xml.slice(afterName, selfClosing ? tagEnd - 1 : tagEnd);
    if (selfClosing || openOnly) {
      position = tagEnd + 1;
      yield { tag, body: "" };
      continue;
    }
    const closeStart = xml.indexOf(close, tagEnd + 1);
    if (closeStart < 0) invalid();
    position = closeStart + close.length;
    yield { tag, body: xml.slice(tagEnd + 1, closeStart) };
  }
}

/**
 * The text of every <t> run inside an element (rich text has several).
 * @param {string} xml
 * @returns {string}
 */
function textRuns(xml) {
  let text = "";
  for (const run of elements(xml, "t")) text += decodeXml(run.body);
  return text;
}

/**
 * @param {string | null} xml
 * @returns {string[]}
 */
function readSharedStrings(xml) {
  if (!xml) return [];
  return Array.from(elements(xml, "si"), (item) => textRuns(item.body));
}

/**
 * "AB12" → 27 (zero-based column).
 * @param {string | undefined} ref
 * @returns {number | null}
 */
function columnIndex(ref) {
  const letters = ref ? /^([A-Z]+)/.exec(ref)?.[1] : undefined;
  if (!letters) return null;
  let index = 0;
  for (const letter of letters)
    index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/**
 * @param {string} tag
 * @param {string} body
 * @param {readonly string[]} sharedStrings
 * @returns {string}
 */
function cellValue(tag, body, sharedStrings) {
  const type = attribute(tag, "t");
  if (type === "inlineStr") return textRuns(body);
  const raw = elements(body, "v").next().value?.body;
  if (raw === undefined) return "";
  const value = decodeXml(raw);
  if (type === "s") return sharedStrings[Number(value)] ?? "";
  if (type === "b") return value === "1" ? "TRUE" : "FALSE";
  return value;
}

/**
 * Reads cells sparsely (column → value) so a far-right column reference costs
 * one entry, not a padded row. Columns empty across the whole sheet are
 * dropped, so the dense rows are only as wide as the columns in use.
 * @param {string} xml
 * @param {readonly string[]} sharedStrings
 * @param {CellBudget} budget
 * @returns {string[][]}
 */
function readSheetRows(xml, sharedStrings, budget) {
  /** @type {Map<number, string>[]} */
  const sparseRows = [];
  /** @type {Set<number>} */
  const usedColumns = new Set();
  for (const rowElement of elements(xml, "row")) {
    /** @type {Map<number, string>} */
    const row = new Map();
    let next = 0;
    for (const cell of elements(rowElement.body, "c")) {
      budget.cells += 1;
      if (budget.cells > MAX_CELLS) fail(TOO_LARGE);
      const column = columnIndex(attribute(cell.tag, "r")) ?? next;
      next = column + 1;
      if (column >= MAX_COLUMNS) continue;
      const value = cellValue(cell.tag, cell.body, sharedStrings).trim();
      if (!value) continue;
      row.set(column, value);
      usedColumns.add(column);
    }
    if (row.size > 0) sparseRows.push(row);
  }

  const columns = Array.from(usedColumns)
    .sort((a, b) => a - b)
    .slice(0, MAX_SHEET_COLUMNS);
  budget.slots += sparseRows.length * columns.length;
  if (budget.slots > MAX_TABLE_SLOTS) fail(TOO_LARGE);

  return sparseRows
    .map((row) => columns.map((column) => row.get(column) ?? ""))
    .filter((row) => row.some((cell) => cell.length > 0));
}

/**
 * What a string costs once posted: its UTF-8 size, but at least 2 bytes per
 * UTF-16 code unit. The parent keeps a string as UTF-16 when the worker's copy
 * was, which is any cell cut from sheet XML holding one non-Latin-1 character
 * (any Arabic text), even an ASCII-only cell.
 * @param {string} value
 * @returns {number}
 */
function postedBytes(value) {
  return Math.max(Buffer.byteLength(value, "utf8"), value.length * 2);
}

/**
 * Charges a sheet's rows to the output budget before they are posted: the
 * structured clone copies a shared string once per cell, so a few KB of XML
 * can expand to GBs in the parent. Data rows (header excluded) count against
 * the row cap; bytes are every cell, plus the header and sheet name again for
 * each data row, as the parent repeats them in every row's chunk (cut to the
 * chunk size there). The parent's own copies (the text, each row's chunk) are
 * bounded by this budget and that cut, not charged again here.
 * @param {string} name
 * @param {readonly string[][]} rows
 * @param {CellBudget} budget
 * @param {OutputLimits} limits
 */
function chargeOutput(name, rows, budget, limits) {
  budget.rows += Math.max(0, rows.length - 1);
  if (budget.rows > limits.maxRows) fail(TOO_MANY_ROWS);

  /** @param {number} bytes */
  const spend = (bytes) => {
    budget.bytes += bytes;
    if (budget.bytes > limits.maxBytes) fail(TOO_LARGE);
  };
  const nameBytes = postedBytes(name);
  spend(nameBytes);
  let headerBytes = 0;
  for (const [index, row] of rows.entries()) {
    if (index > 0) spend(headerBytes + nameBytes);
    for (const cell of row) {
      const bytes = postedBytes(cell);
      if (index === 0) headerBytes += bytes;
      spend(bytes);
    }
  }
}

/**
 * @param {string} target
 * @returns {string}
 */
function resolveTarget(target) {
  if (target.startsWith("/")) return target.slice(1);
  /** @type {string[]} */
  const segments = [];
  for (const segment of `xl/${target}`.split("/")) {
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return segments.join("/");
}

/**
 * Every sheet in workbook order, with its non-empty rows. `maxBytes` caps the
 * inflated entries and, separately, the text posted back.
 * @param {Buffer} buffer
 * @param {OutputLimits} limits
 * @returns {XlsxSheet[]}
 */
function readXlsxSheets(buffer, limits) {
  const read = createEntryReader(buffer, limits.maxBytes);
  const workbook = read("xl/workbook.xml");
  if (!workbook) invalid();

  const rels = read("xl/_rels/workbook.xml.rels") ?? "";
  /** @type {Map<string, string>} */
  const targets = new Map();
  for (const relationship of elements(rels, "Relationship", true)) {
    const id = attribute(relationship.tag, "Id");
    const target = attribute(relationship.tag, "Target");
    if (id && target) targets.set(id, resolveTarget(target));
  }

  const sharedStrings = readSharedStrings(read("xl/sharedStrings.xml"));
  /** @type {CellBudget} */
  const budget = { cells: 0, slots: 0, rows: 0, bytes: 0 };
  /** @type {XlsxSheet[]} */
  const sheets = [];
  const sheetTags = Array.from(elements(workbook, "sheet", true));
  for (const [index, sheet] of sheetTags.entries()) {
    const name = attribute(sheet.tag, "name") ?? `Sheet${index + 1}`;
    const relId = attribute(sheet.tag, "r:id");
    const path =
      (relId && targets.get(relId)) ?? `xl/worksheets/sheet${index + 1}.xml`;
    const xml = read(path);
    if (!xml) continue;
    const rows = readSheetRows(xml, sharedStrings, budget);
    chargeOutput(name, rows, budget, limits);
    sheets.push({ name, rows });
  }
  return sheets;
}

/** @type {{ data: Uint8Array, maxBytes: number, maxRows: number }} */
const { data, maxBytes, maxRows } = workerData;
/** @type {{ sheets: XlsxSheet[] } | { failure: string }} */
let result;
try {
  const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  result = { sheets: readXlsxSheets(buffer, { maxBytes, maxRows }) };
} catch (error) {
  // Only the reader's own refusals are posted; anything else is a crash.
  if (!(error instanceof Error) || !("xlsxFailure" in error)) throw error;
  result = { failure: String(error.xlsxFailure) };
}
// No transfer list: the result is a plain structured-clone copy, which
// chargeOutput has already bounded.
parentPort?.postMessage(result, []);
