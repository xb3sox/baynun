# ADR-003: Document Ingestion & Multi-Format Parsing Strategy

## Status

Accepted (Subject to Phase 0 Human Review)

## Context & Purpose

Baynun enables users to ground agents on heterogeneous document sources: PDF, DOCX, PPTX, XLSX, CSV, TXT, Markdown, pasted text, structured Q&A, and websites. The platform must extract text, preserve layout (tables, headings, page boundaries), prevent memory exhaustion from decompression bombs, and chunk text intelligently for retrieval. We must establish a robust runtime boundary for parsing.

## Current Repository Capability

TurboStarter Core has no document parsing capabilities. Storage is handled via S3 presigned URLs in `@workspace/storage`.

## Options Considered

1. **Option A: Direct in-process Node.js parsing for all formats.**
   - _Pros:_ No separate microservices.
   - _Cons:_ Heavy native bindings (`pdfjs-dist`, `xlsx`) in the Next.js/Hono server process; risk of server crash on malicious or memory-intensive files; poor table structure recognition from complex PDFs.
2. **Option B: Embedded Python script execution from Node.js runtime.**
   - _Pros:_ Direct access to Python ML libraries.
   - _Cons:_ Extremely fragile process management, IPC overhead, concurrency bottlenecks, breaks serverless and container boundaries; explicitly discouraged by repository rules.
3. **Option C: Tiered Ingestion Architecture with Service Boundary (Recommended).**
   - **Internal Adapter:** Define `@workspace/api/src/modules/knowledge/parser.ts` implementing `IDocumentParser`.
   - **Phase 1 (Secure Vertical Slice):** Implement lightweight, pure-TypeScript PDF parser (`unpdf` / `pdf-parse`) and plain-text extractors running in bounded worker execution.
   - **Phase 2 (MVP & Staging Hardening):** Deploy IBM Docling via standalone container (`docling-serve` HTTP API) for deep PDF/DOCX/PPTX table extraction and layout analysis. All calls routed through the `IDocumentParser` adapter.

## Ingestion Pipeline Steps

1. **Validation & Quota:** Check mime type, signature (magic numbers), file size limit (e.g. 25MB), and workspace storage entitlement.
2. **Raw Storage:** Store original file in S3 under `${workspace_id}/sources/${source_id}/original.${ext}`.
3. **Async Job Submission:** Create `ingestion_job` in PostgreSQL with status `pending`.
4. **Parsing & Lineage:** Extract content preserving page numbers, section headers, and tabular markdown.
5. **Structure-Aware Chunking:** Chunk by semantic boundaries (headers, paragraphs, table rows) with token limits (500 tokens, 10% overlap).
6. **Vector Embedding & Storage:** Generate embeddings and store vectors with mandatory workspace and document metadata.

## Security & Protection Measures

- Decompression bomb detection (zip slip, ratio checks on DOCX/XLSX).
- Maximum page count limits per document.
- Isolated parsing container cannot access the main database or internal network.

## Evaluation

- **Compatibility:** Excellent. HTTP adapter boundary decouples Python dependencies from the TypeScript monorepo.
- **Maintenance Status:** Docling is actively developed by IBM under MIT license.
- **License:** MIT.
- **Cost & Operational Burden:** Low in Phase 1 (zero extra infrastructure); moderate in Phase 2 (one container service).
- **Replacement Path:** Switchable via `IDocumentParser` interface to Amazon Textract, Azure Document Intelligence, or Unstructured.io if required.

## Decision & Recommendation

Adopt **Option C**. Standardize on `IDocumentParser` interface with TypeScript PDF parsing in Phase 1, upgrading to containerized Docling service in Phase 2.

## Required Approval

Human review required prior to Phase 1 implementation.
