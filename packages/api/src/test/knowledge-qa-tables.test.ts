import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { Worker } from "node:worker_threads";
import { deflateRawSync } from "node:zlib";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { inArray } from "@workspace/db";
import {
  agent,
  dataSource,
  documentChunk,
  ingestionJob,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  KNOWLEDGE_MAX_TABLE_ROWS,
  KNOWLEDGE_QA_MAX_PAIR_CHARS,
  KNOWLEDGE_XLSX_CONTENT_TYPE,
} from "@workspace/shared/constants";
import { generateId } from "@workspace/shared/utils";

import {
  ParserDecompressionBombError,
  ParserTableRowLimitError,
  ParserTimeoutError,
  ParserUnsupportedFormatError,
} from "../modules/core/contracts";
import { publicFailureReason } from "../modules/knowledge/failure-reason";
import { claimAndProcessNextJob } from "../modules/knowledge/indexer";
import {
  createUnpdfDocumentParser,
  parseQaChunkContent,
  parseXlsxInWorker,
} from "../modules/knowledge/parser";
import { createPgVectorStore } from "../modules/knowledge/vector-store";

import type { IndexerDependencies } from "../modules/knowledge/indexer";

/** A ZIP with the given entries (stored, or deflated when asked). */
function buildZip(
  entries: readonly { name: string; text: string; deflate?: boolean }[],
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.text, "utf8");
    const data = entry.deflate ? deflateRawSync(raw) : raw;
    const method = entry.deflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** A sheet with an "Item" header and `count` numbered data rows. */
function sheetXml(count: number): string {
  const rows = Array.from(
    { length: count },
    (_, idx) =>
      `<row r="${idx + 2}"><c r="A${idx + 2}"><v>${idx}</v></c></row>`,
  ).join("");
  return `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>${rows}</sheetData></worksheet>`;
}

/** Row `row` with one cell that references shared string 0. */
function everyRowShared(row: number): string {
  return `<row r="${row}"><c r="A${row}" t="s"><v>0</v></c></row>`;
}

/** Shared string 0 in the header only; each data row holds its number. */
function headerShared(row: number): string {
  return row === 1
    ? everyRowShared(1)
    : `<row r="${row}"><c r="A${row}"><v>${row}</v></c></row>`;
}

/** An "Item" header; every data row references shared string 0. */
function valuesShared(row: number): string {
  return row === 1
    ? `<row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c></row>`
    : everyRowShared(row);
}

/**
 * Sheet "A" of `rowCount` rows (header included) built by `rowXml`, with
 * `text` as its only shared string: a few KB on disk however often the rows
 * reference it.
 */
function sharedStringWorkbook(
  text: string,
  rowXml: (row: number) => string,
  rowCount: number,
): Buffer {
  const rows = Array.from({ length: rowCount }, (_, idx) => rowXml(idx + 1));
  return buildZip([
    {
      name: "xl/workbook.xml",
      text: `<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/sharedStrings.xml",
      text: `<sst><si><t>${text}</t></si></sst>`,
      deflate: true,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      text: `<worksheet>${rows.join("")}</worksheet>`,
      deflate: true,
    },
  ]);
}

/** A full GC, so a heap reading counts what is kept, not garbage. */
function collectGarbage(): void {
  setFlagsFromString("--expose-gc");
  const gc: unknown = runInNewContext("gc");
  if (typeof gc !== "function") throw new Error("gc is not available");
  Reflect.apply(gc, undefined, []);
}

/** Two sheets: shared strings, an inline string, a number, a gap column. */
function buildWorkbook(): Buffer {
  return buildZip([
    {
      name: "xl/workbook.xml",
      text: `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Prices" sheetId="1" r:id="rId1"/><sheet name="Hours &amp; days" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      text: `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
    },
    {
      name: "xl/sharedStrings.xml",
      text: `<?xml version="1.0"?><sst><si><t>Product</t></si><si><t>Price</t></si><si><r><t>Latte</t></r><r><t xml:space="preserve"> large</t></r></si><si><t>Day</t></si></sst>`,
      deflate: true,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      text: `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>18.5</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Mocha &lt;iced&gt;</t></is></c><c r="C3"><v>1</v></c></row><row r="4"><c r="A4" s="1"/></row></sheetData></worksheet>`,
      deflate: true,
    },
    {
      name: "xl/worksheets/sheet2.xml",
      text: `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>3</v></c></row><row r="2"><c r="A2" t="b"><v>1</v></c></row></sheetData></worksheet>`,
    },
  ]);
}

describe("tabular sources are read one chunk per row", () => {
  const parser = createUnpdfDocumentParser();

  it("splits a CSV into one chunk per data row, each with the headers", async () => {
    const parsed = await parser.parse({
      workspaceId: "org_rows",
      sourceId: "src_rows",
      fileBuffer: Buffer.from(
        "Product,Price\nLatte,18\nMocha,21\nTea,9\n",
        "utf8",
      ),
      contentType: "text/csv",
      filename: "menu.csv",
    });
    expect(parsed.extractedTablesCount).toBe(1);
    expect(parsed.chunks.map((chunk) => chunk.content)).toEqual([
      "Row 1: Product: Latte | Price: 18",
      "Row 2: Product: Mocha | Price: 21",
      "Row 3: Product: Tea | Price: 9",
    ]);
    expect(parsed.chunks[1]).toMatchObject({
      heading: "menu.csv (row 2)",
      tableMarkdown: "| Product | Price |\n| --- | --- |\n| Mocha | 21 |",
      metadata: { chunkIndex: 1, rowStart: 2, rowEnd: 2 },
    });
  });

  it("reads every sheet of an XLSX workbook, one chunk per row", async () => {
    const parsed = await parser.parse({
      workspaceId: "org_rows",
      sourceId: "src_xlsx",
      fileBuffer: buildWorkbook(),
      contentType: KNOWLEDGE_XLSX_CONTENT_TYPE,
      filename: "menu.xlsx",
    });
    expect(parsed.extractedTablesCount).toBe(2);
    expect(parsed.totalPages).toBe(2);
    expect(parsed.chunks.map((chunk) => chunk.content)).toEqual([
      "Prices row 1: Product: Latte large | Price: 18.5 | Column_3: ",
      "Prices row 2: Product: Mocha <iced> | Price:  | Column_3: 1",
      "Hours & days row 1: Day: TRUE",
    ]);
    expect(parsed.chunks.map((chunk) => chunk.metadata.chunkIndex)).toEqual([
      0, 1, 2,
    ]);
    expect(parsed.chunks[2]).toMatchObject({
      heading: "menu.xlsx › Hours & days (row 1)",
      pageNumber: 2,
      metadata: { sheet: "Hours & days" },
    });
  });

  it("refuses a CSV with more data rows than the cap, with a readable reason", async () => {
    const rows = Array.from(
      { length: KNOWLEDGE_MAX_TABLE_ROWS + 1 },
      (_, idx) => `Item ${idx},${idx}`,
    );
    const error = await parser
      .parse({
        workspaceId: "org_rows",
        sourceId: "src_big_csv",
        fileBuffer: Buffer.from(`Product,Price\n${rows.join("\n")}`, "utf8"),
        contentType: "text/csv",
        filename: "big.csv",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ParserTableRowLimitError);
    expect(publicFailureReason((error as Error).message)).toBe(
      `File exceeds ${KNOWLEDGE_MAX_TABLE_ROWS} row limit`,
    );
  });

  it("accepts a CSV with exactly the row cap", async () => {
    const rows = Array.from(
      { length: KNOWLEDGE_MAX_TABLE_ROWS },
      (_, idx) => `Item ${idx},${idx}`,
    );
    const parsed = await parser.parse({
      workspaceId: "org_rows",
      sourceId: "src_cap_csv",
      fileBuffer: Buffer.from(`Product,Price\n${rows.join("\n")}`, "utf8"),
      contentType: "text/csv",
      filename: "cap.csv",
    });
    expect(parsed.chunks).toHaveLength(KNOWLEDGE_MAX_TABLE_ROWS);
  });

  it("refuses a CSV whose large header every row's chunk would repeat, before building the chunks", async () => {
    // A 1 MiB header and 300 short rows: about 1 MB on disk, but each row's
    // chunk repeats the header (+690 MB of parent RSS on main, measured).
    const rows = Array.from({ length: 300 }, (_, idx) => `${idx},x`);
    const csv = Buffer.from(
      `${"x".repeat(1024 * 1024)},B\n${rows.join("\n")}`,
      "utf8",
    );
    expect(csv.byteLength).toBeLessThan(1.1 * 1024 * 1024);

    const rssBefore = process.memoryUsage().rss;
    const error = await parser
      .parse({
        workspaceId: "org_rows",
        sourceId: "src_csv_header_bomb",
        fileBuffer: csv,
        contentType: "text/csv",
        filename: "bomb.csv",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ParserDecompressionBombError);
    expect(publicFailureReason((error as Error).message)).toBe(
      "Document exceeds safe uncompressed size limit",
    );
    expect(process.memoryUsage().rss - rssBefore).toBeLessThan(
      100 * 1024 * 1024,
    );
  });

  it.each([
    [1_400, "accepts"],
    [1_500, "refuses"],
  ])(
    "counts a CSV's header and each row's chunk text against the output budget for %i rows (%s)",
    async (count, outcome) => {
      // A 10,000-character header, at 2 bytes a character: 20 KB again per
      // row (as the XLSX worker counts it), plus the ~8,000 characters each
      // row's chunk keeps (content and markdown, each cut to 4,000): ~36 KB a
      // row, so ~50.5 MB for 1,400 rows and ~54.1 MB for 1,500, against the
      // 50 MiB (52.4 MB) budget.
      const rows = Array.from({ length: count }, (_, idx) => `${idx}`);
      const result = await parser
        .parse({
          workspaceId: "org_rows",
          sourceId: "src_csv_budget",
          fileBuffer: Buffer.from(
            `${"x".repeat(10_000)}\n${rows.join("\n")}`,
            "utf8",
          ),
          contentType: "text/csv",
          filename: "budget.csv",
        })
        .catch((caught: unknown) => caught);
      if (outcome === "accepts") {
        expect(result).toMatchObject({ chunks: { length: count } });
      } else {
        expect(result).toBeInstanceOf(ParserDecompressionBombError);
      }
    },
  );

  it("refuses a CSV whose short headers pad every row past the slots a workbook may hold", async () => {
    // 2,500 one-letter headers and 1,000 one-cell rows: about 9 KB on disk,
    // but every row's chunk is built 2,500 columns wide (2.5M slots, over the
    // 2M the XLSX reader allows).
    const header = Array.from({ length: 2_500 }, () => "a").join(",");
    const rows = Array.from({ length: 1_000 }, (_, idx) => `${idx}`);
    const error = await parser
      .parse({
        workspaceId: "org_rows",
        sourceId: "src_csv_wide",
        fileBuffer: Buffer.from(`${header}\n${rows.join("\n")}`, "utf8"),
        contentType: "text/csv",
        filename: "wide.csv",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ParserDecompressionBombError);
  });

  it.each([
    [
      "a pipe header the markdown escapes to twice its length",
      () =>
        [
          `ب${"|".repeat(5_200)}`,
          ...Array.from({ length: 4_999 }, () => "1"),
        ].join("\n"),
    ],
    [
      "400 Arabic headers and one-character cells",
      () => {
        const header = Array.from(
          { length: 400 },
          (_, idx) => `عمود${String(idx).padStart(7, "0")}`,
        ).join(",");
        const row = Array.from({ length: 400 }, () => "1").join(",");
        return [header, ...Array.from({ length: 4_999 }, () => row)].join("\n");
      },
    ],
  ])(
    "refuses a CSV whose rows' chunk text would pass the output budget: %s",
    async (_shape, buildCsv) => {
      // Both fit the budget when only the cells and the header per row are
      // counted, yet each row's chunk keeps ~8,000 two-byte characters
      // (content and markdown): ~80 MB for 4,999 rows (+151 MB and +166 MB
      // of parent heap before the chunks were cut and counted, measured).
      const error = await parser
        .parse({
          workspaceId: "org_rows",
          sourceId: "src_csv_chunk_text",
          fileBuffer: Buffer.from(buildCsv(), "utf8"),
          contentType: "text/csv",
          filename: "chunks.csv",
        })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ParserDecompressionBombError);
    },
  );

  it("cuts every table chunk's content and markdown to 4,000 characters, headers-only tables too", async () => {
    // Escaped for markdown, this header is 10,001 characters.
    const header = `ب${"|".repeat(5_000)}`;
    const parse = (csv: string) =>
      parser.parse({
        workspaceId: "org_rows",
        sourceId: "src_csv_cut",
        fileBuffer: Buffer.from(csv, "utf8"),
        contentType: "text/csv",
        filename: "cut.csv",
      });

    const withRows = await parse(`${header},Price\nLatte,18\nMocha,21`);
    const headersOnly = await parse(header);
    const chunks = [...withRows.chunks, ...headersOnly.chunks];
    expect(chunks).toHaveLength(3);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(4_000);
      expect(chunk.tableMarkdown).toHaveLength(4_000);
      expect(chunk.tableMarkdown?.startsWith("| ب\\|\\|")).toBe(true);
    }
    expect(withRows.chunks[1]?.content.startsWith("Row 2: ب||")).toBe(true);
    expect(headersOnly.chunks[0]?.content.startsWith("Headers: ب||")).toBe(
      true,
    );
  });

  it("counts rows across every sheet of a workbook against the cap", async () => {
    const half = Math.ceil((KNOWLEDGE_MAX_TABLE_ROWS + 1) / 2);
    const workbook = buildZip([
      {
        name: "xl/workbook.xml",
        text: `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="A" sheetId="1" r:id="rId1"/><sheet name="B" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        text: `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      { name: "xl/worksheets/sheet1.xml", text: sheetXml(half), deflate: true },
      { name: "xl/worksheets/sheet2.xml", text: sheetXml(half), deflate: true },
    ]);
    const error = await parser
      .parse({
        workspaceId: "org_rows",
        sourceId: "src_big_xlsx",
        fileBuffer: workbook,
        contentType: KNOWLEDGE_XLSX_CONTENT_TYPE,
        filename: "big.xlsx",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ParserTableRowLimitError);
  });

  it("refuses a file that is not a workbook with a reason the person can read", async () => {
    const error = await parser
      .parse({
        workspaceId: "org_rows",
        sourceId: "src_bad",
        fileBuffer: Buffer.from("Product,Price\nLatte,18", "utf8"),
        contentType: KNOWLEDGE_XLSX_CONTENT_TYPE,
        filename: "renamed.xlsx",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ParserUnsupportedFormatError);
    expect(publicFailureReason((error as Error).message)).toBe(
      "Unsupported content type: Invalid XLSX workbook",
    );
  });

  it("stops inflating once a workbook expands past the limit", async () => {
    const bomb = buildZip([
      {
        name: "xl/workbook.xml",
        text: `<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        text: `<worksheet>${"<row/>".repeat(50_000)}</worksheet>`,
        deflate: true,
      },
    ]);
    await expect(parseXlsxInWorker(bomb, { maxBytes: 10_000 })).rejects.toThrow(
      ParserDecompressionBombError,
    );
  });

  it("keeps rows as wide as the columns in use, not the cell reference", async () => {
    const rows = Array.from(
      { length: 5_000 },
      (_, idx) => `<row r="${idx + 1}"><c r="XFD${idx + 1}"><v>1</v></c></row>`,
    ).join("");
    const workbook = buildZip([
      {
        name: "xl/workbook.xml",
        text: `<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        text: `<worksheet>${rows}</worksheet>`,
        deflate: true,
      },
    ]);
    const [sheet] = await parseXlsxInWorker(workbook);
    expect(sheet?.rows).toHaveLength(5_000);
    expect(sheet?.rows.every((row) => row.length === 1)).toBe(true);
  });

  it("refuses a workbook with more cells than it will read", async () => {
    const cells = "<c><v>1</v></c>".repeat(1_000);
    const workbook = buildZip([
      {
        name: "xl/workbook.xml",
        text: `<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        text: `<worksheet>${`<row>${cells}</row>`.repeat(1_001)}</worksheet>`,
        deflate: true,
      },
    ]);
    await expect(parseXlsxInWorker(workbook)).rejects.toThrow(
      ParserDecompressionBombError,
    );
  });

  it.each([
    ["every row", everyRowShared],
    ["the header, which every row's chunk repeats", headerShared],
  ])(
    "refuses one large shared string in %s before the parent copies it",
    async (_, rowXml) => {
      // 1 MiB of text referenced from 300 rows: a few KB on disk, but each
      // reference is a full copy once it leaves the worker (~300 MB+).
      const workbook = sharedStringWorkbook(
        "x".repeat(1024 * 1024),
        rowXml,
        300,
      );
      expect(workbook.byteLength).toBeLessThan(10_000);

      const rssBefore = process.memoryUsage().rss;
      const error = await parser
        .parse({
          workspaceId: "org_rows",
          sourceId: "src_shared_string_bomb",
          fileBuffer: workbook,
          contentType: KNOWLEDGE_XLSX_CONTENT_TYPE,
          filename: "bomb.xlsx",
        })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ParserDecompressionBombError);
      expect(process.memoryUsage().rss - rssBefore).toBeLessThan(
        100 * 1024 * 1024,
      );
    },
  );

  it.each([
    ["every data row", valuesShared],
    ["the header", headerShared],
  ])(
    "refuses a 10 KB shared string in %s once it is counted as the parent keeps it (UTF-16)",
    async (_, rowXml) => {
      // `|` is 1 byte of UTF-8 but 2 in the parent (one Arabic letter makes
      // the whole string UTF-16), and each `|` doubles in the markdown.
      const workbook = sharedStringWorkbook(
        `${"|".repeat(10_000)}ب`,
        rowXml,
        KNOWLEDGE_MAX_TABLE_ROWS,
      );
      expect(workbook.byteLength).toBeLessThan(50_000);
      const error = await parser
        .parse({
          workspaceId: "org_rows",
          sourceId: "src_utf16_bomb",
          fileBuffer: workbook,
          contentType: KNOWLEDGE_XLSX_CONTENT_TYPE,
          filename: "bomb.xlsx",
        })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ParserDecompressionBombError);
    },
  );

  it("accepts a workbook just under the budget, and the parent keeps about the budget, not a multiple", async () => {
    // ~50 MB as counted (2,500 rows × 10 KB × 2 bytes): accepted. The parent
    // keeps the text (~50 MB) and each row's chunk and markdown, cut to 4,000
    // characters (~40 MB): ~87 MB measured, against ~190 MB when every chunk
    // kept its full row and escaped markdown.
    const workbook = sharedStringWorkbook(
      `${"|".repeat(10_000)}ب`,
      valuesShared,
      2_501,
    );
    collectGarbage();
    const heapBefore = process.memoryUsage().heapUsed;
    const parsed = await parser.parse({
      workspaceId: "org_rows",
      sourceId: "src_near_budget",
      fileBuffer: workbook,
      contentType: KNOWLEDGE_XLSX_CONTENT_TYPE,
      filename: "near-budget.xlsx",
    });
    // The worker's message is let go on a later turn of the event loop.
    await new Promise((resolve) => setTimeout(resolve, 50));
    collectGarbage();
    const kept = process.memoryUsage().heapUsed - heapBefore;

    expect(parsed.chunks).toHaveLength(2_500);
    for (const chunk of parsed.chunks) {
      expect(chunk.content.length).toBeLessThanOrEqual(4000);
      expect(chunk.tableMarkdown?.length).toBeLessThanOrEqual(4000);
    }
    expect(kept).toBeLessThan(120 * 1024 * 1024);
  });

  it("cuts each row's chunk and markdown to the chunk size, however long the header", async () => {
    const header = "|".repeat(20_000);
    const rows = Array.from({ length: 300 }, (_, idx) => `${idx},x`);
    const parsed = await parser.parse({
      workspaceId: "org_rows",
      sourceId: "src_long_header",
      fileBuffer: Buffer.from(`${header},B\n${rows.join("\n")}`, "utf8"),
      contentType: "text/csv",
      filename: "long.csv",
    });
    expect(parsed.chunks).toHaveLength(300);
    expect(parsed.chunks[1]?.content).toBe(
      `Row 2: ${header}: 1 | B: x`.slice(0, 4000),
    );
    expect(parsed.chunks[1]?.tableMarkdown).toBe(
      `| ${header.replaceAll("|", "\\|")} | B |`.slice(0, 4000),
    );
    for (const chunk of parsed.chunks) {
      expect(chunk.content).toHaveLength(4000);
      expect(chunk.tableMarkdown).toHaveLength(4000);
    }
  });

  it("refuses a workbook over the row cap in the worker, before its rows are copied out", async () => {
    const workbook = (count: number) =>
      buildZip([
        {
          name: "xl/workbook.xml",
          text: `<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`,
        },
        {
          name: "xl/worksheets/sheet1.xml",
          text: sheetXml(count),
          deflate: true,
        },
      ]);
    await expect(
      parseXlsxInWorker(workbook(KNOWLEDGE_MAX_TABLE_ROWS + 1)),
    ).rejects.toThrow(ParserTableRowLimitError);
    const [sheet] = await parseXlsxInWorker(workbook(KNOWLEDGE_MAX_TABLE_ROWS));
    expect(sheet?.rows).toHaveLength(KNOWLEDGE_MAX_TABLE_ROWS + 1);
  });

  it.each([
    ["an unclosed <row>", `<worksheet>${"<row>".repeat(200_000)}</worksheet>`],
    [
      "an unclosed <c>",
      `<worksheet><row>${"<c>".repeat(200_000)}</row></worksheet>`,
    ],
    [
      "an unclosed <v>",
      `<worksheet><row><c>${"<v>".repeat(200_000)}</c></row></worksheet>`,
    ],
    ["an open tag with no end", `<worksheet>${"<row ".repeat(200_000)}`],
  ])(
    "refuses a sheet with %s quickly, without rescanning",
    async (_, sheet) => {
      const workbook = buildZip([
        {
          name: "xl/workbook.xml",
          text: `<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`,
        },
        { name: "xl/worksheets/sheet1.xml", text: sheet, deflate: true },
      ]);
      const started = performance.now();
      await expect(parseXlsxInWorker(workbook)).rejects.toThrow(
        ParserUnsupportedFormatError,
      );
      expect(performance.now() - started).toBeLessThan(1_000);
    },
  );

  it("refuses a workbook whose sheet list never closes a tag, quickly", async () => {
    const workbook = buildZip([
      {
        name: "xl/workbook.xml",
        text: `<workbook><sheets>${"<sheet ".repeat(200_000)}`,
        deflate: true,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        text: `<Relationships><Relationship Target="${"a".repeat(1_000_000)}`,
        deflate: true,
      },
    ]);
    const started = performance.now();
    await expect(parseXlsxInWorker(workbook)).rejects.toThrow(
      ParserUnsupportedFormatError,
    );
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("turns a stored Q&A chunk back into its pair", () => {
    expect(
      parseQaChunkContent("Question: Open?\nAnswer: 9 to 5\nDaily"),
    ).toEqual({ question: "Open?", answer: "9 to 5\nDaily" });
    expect(parseQaChunkContent("Row 1: Product: Latte")).toBeNull();
  });

  it("stores a long Q&A pair whole, so the edit form gets it back exactly", async () => {
    const question = "What is the refund policy?";
    const answer = "Refunds within 30 days.\n"
      .repeat(400)
      .slice(0, KNOWLEDGE_QA_MAX_PAIR_CHARS - question.length);
    expect(answer.length).toBeGreaterThan(7000);
    const parsed = await parser.parse({
      workspaceId: "org_qa",
      sourceId: "src_long_qa",
      fileBuffer: Buffer.from(JSON.stringify([{ question, answer }]), "utf8"),
      contentType: "application/x-qa+json",
      filename: "faq",
    });
    expect(parsed.chunks).toHaveLength(1);
    expect(parseQaChunkContent(parsed.chunks?.[0]?.content ?? "")).toEqual({
      question,
      answer: answer.trim(),
    });
  });

  it("refuses a Q&A pair longer than one chunk, instead of cutting it", async () => {
    const error = await parser
      .parse({
        workspaceId: "org_qa",
        sourceId: "src_too_long_qa",
        fileBuffer: Buffer.from(
          JSON.stringify([
            { question: "Q", answer: "a".repeat(KNOWLEDGE_QA_MAX_PAIR_CHARS) },
          ]),
          "utf8",
        ),
        contentType: "application/x-qa+json",
        filename: "faq",
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ParserUnsupportedFormatError);
    expect(publicFailureReason((error as Error).message)).toBe(
      `Unsupported content type: Invalid Q&A JSON format; a question and its answer may hold at most ${KNOWLEDGE_QA_MAX_PAIR_CHARS} characters`,
    );
  });

  it("keeps a question with a line starting 'Answer: ' in one piece", async () => {
    const parsed = await parser.parse({
      workspaceId: "org_qa",
      sourceId: "src_tricky_qa",
      fileBuffer: Buffer.from(
        JSON.stringify([
          { question: "Open late?\nAnswer: tell me", answer: "Until 11" },
        ]),
        "utf8",
      ),
      contentType: "application/x-qa+json",
      filename: "faq",
    });
    expect(parseQaChunkContent(parsed.chunks?.[0]?.content ?? "")).toEqual({
      question: "Open late? Answer: tell me",
      answer: "Until 11",
    });
  });
});

const DIMS = 1536;
const createdOrgIds: string[] = [];

function unitVector(seed: number): number[] {
  let s = seed >>> 0;
  const v = Array.from({ length: DIMS }, () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  });
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0));
  return v.map((x) => x / n);
}

describe("hybrid search ranks a Q&A answer above free text on a tie", () => {
  const runId = generateId();
  const orgId = `org_qatie_${runId}`;
  const agentId = `agt_qatie_${runId}`;
  const query = unitVector(7);
  // Nearly the query: dense rank 2 behind the text chunk's exact match.
  const close = query.map((x, i) => x + (unitVector(11)[i] ?? 0) * 0.02);
  const textChunkId = generateId();
  const qaChunkId = generateId();

  beforeAll(async () => {
    await db.insert(organization).values({
      id: orgId,
      name: `QA tie ${runId}`,
      slug: `qa-tie-${runId.toLowerCase()}`,
      createdAt: new Date(),
    });
    createdOrgIds.push(orgId);
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "tie",
      slug: "tie",
      status: "active",
    });
    const textSourceId = `src_text_${runId}`;
    const qaSourceId = `src_qa_${runId}`;
    await db.insert(dataSource).values([
      {
        id: textSourceId,
        workspaceId: orgId,
        agentId,
        type: "text",
        name: "policy.md",
        status: "ready",
        contentHash: `text_${runId}`,
      },
      {
        id: qaSourceId,
        workspaceId: orgId,
        agentId,
        type: "qa",
        name: "faq",
        status: "ready",
        contentHash: `qa_${runId}`,
      },
    ]);
    // Text: dense rank 1, keyword rank 2. Q&A: dense rank 2, keyword rank 1.
    // Both score 1/61 + 1/62, an exact tie.
    await db.insert(documentChunk).values([
      {
        id: textChunkId,
        sourceId: textSourceId,
        workspaceId: orgId,
        agentId,
        chunkIndex: 0,
        content:
          "Our store policy covers shipping, warranty, gift cards and a refund.",
        tokenCount: 12,
        embedding: query,
      },
      {
        id: qaChunkId,
        sourceId: qaSourceId,
        workspaceId: orgId,
        agentId,
        chunkIndex: 0,
        content:
          "Question: refund?\nAnswer: refund in 14 days, refund to card.",
        tokenCount: 12,
        embedding: close,
      },
    ]);
  }, 30_000);

  afterAll(async () => {
    await db
      .delete(organization)
      .where(inArray(organization.id, createdOrgIds));
  });

  it("puts the Q&A chunk first when both chunks score the same", async () => {
    const results = await createPgVectorStore().search({
      workspaceId: orgId,
      agentId,
      denseVector: query,
      queryText: "refund",
      limit: 5,
      scoreThreshold: 0.1,
    });
    expect(results.map((r) => r.chunkId)).toEqual([qaChunkId, textChunkId]);
    expect(results[0]?.score).toBe(results[1]?.score);
    // Without the tie-break the text chunk (higher dense score) came first.
    expect(results[1]?.denseScore).toBeGreaterThan(results[0]?.denseScore ?? 1);
  });
});

describe("XLSX parsing runs in a thread with a hard time limit", () => {
  const runId = generateId();
  const orgId = `org_xlsxto_${runId}`;
  const agentId = `agt_xlsxto_${runId}`;

  beforeAll(async () => {
    await db.insert(organization).values({
      id: orgId,
      name: `XLSX timeout ${runId}`,
      slug: `xlsx-to-${runId.toLowerCase()}`,
      createdAt: new Date(),
    });
    createdOrgIds.push(orgId);
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "xlsx",
      slug: "xlsx",
      status: "draft",
    });
  }, 30_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await db
      .delete(organization)
      .where(inArray(organization.id, createdOrgIds));
  });

  async function queueXlsx(name: string) {
    const sourceId = generateId();
    await db.insert(dataSource).values({
      id: sourceId,
      workspaceId: orgId,
      agentId,
      type: "file",
      name,
      status: "pending",
      storagePath: `${orgId}/knowledge/${name}`,
      contentHash: `xlsx_${sourceId}`,
      metadata: { contentType: KNOWLEDGE_XLSX_CONTENT_TYPE, sizeBytes: 1 },
    });
    const [job] = await db
      .insert(ingestionJob)
      .values({ workspaceId: orgId, sourceId, idempotencyKey: sourceId })
      .returning({ id: ingestionJob.id });
    return { sourceId, jobId: job?.id ?? "" };
  }

  it("kills a parse past its budget, fails the job with a readable reason, then serves the next job", async () => {
    const files = new Map([
      ["slow.xlsx", slowWorkbook()],
      ["menu.xlsx", buildWorkbook()],
    ]);
    const real = createUnpdfDocumentParser({ parseTimeoutMs: 300 });
    const deps: IndexerDependencies = {
      parser: {
        supportsContentType: () => true,
        // The real parser on the real file, as the worker would fetch it.
        parse: (input) =>
          real.parse({
            ...input,
            storageUrl: undefined,
            fileBuffer: files.get(input.filename),
          }),
      },
      embedder: {
        getDimensions: () => DIMS,
        generateEmbeddings: ({ texts }) =>
          Promise.resolve({
            embeddings: texts.map((_, idx) => ({
              embedding: unitVector(idx + 1),
              tokenCount: 1,
            })),
            model: "test-embedding",
            totalTokens: texts.length,
          }),
      },
    };

    const slow = await queueXlsx("slow.xlsx");
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    const startedAt = Date.now();
    const failed = await claimAndProcessNextJob(deps, { workspaceId: orgId });
    expect(failed?.sourceId).toBe(slow.sourceId);
    expect(failed?.status).toBe("failed");
    expect(failed?.errorMessage).toBe(new ParserTimeoutError().message);
    expect(publicFailureReason(failed?.errorMessage)).toBe(
      "Document parsing timed out",
    );
    // Stopped at the budget, not after the seconds a full read takes.
    expect(Date.now() - startedAt).toBeLessThan(1_500);
    // The thread was killed, and it did stop.
    expect(terminate).toHaveBeenCalledTimes(1);
    await expect(terminate.mock.results[0]?.value).resolves.toBeTypeOf(
      "number",
    );

    const menu = await queueXlsx("menu.xlsx");
    const served = await claimAndProcessNextJob(deps, { workspaceId: orgId });
    expect(served?.sourceId).toBe(menu.sourceId);
    expect(served?.status).toBe("ready");
    expect(served?.totalChunks).toBeGreaterThan(0);

    await db
      .update(ingestionJob)
      .set({ status: "failed" })
      .where(inArray(ingestionJob.id, [slow.jobId, menu.jobId]));
  }, 30_000);
});

/** About 1M cells, under every reader limit: seconds of work, not ms. */
function slowWorkbook(): Buffer {
  const row = `<row>${'<c t="inlineStr"><is><t>&amp;&#x41;&lt;</t></is></c>'.repeat(500)}</row>`;
  return buildZip([
    {
      name: "xl/workbook.xml",
      text: `<workbook><sheets><sheet name="A"/></sheets></workbook>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      text: `<worksheet>${row.repeat(1_990)}</worksheet>`,
      deflate: true,
    },
  ]);
}
