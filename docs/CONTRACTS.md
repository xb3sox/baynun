# Baynun — Product-Owned Adapter Contracts & Interfaces

Purpose: adapter interfaces the product owns. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review  
**Package Location:** `@workspace/api/src/modules/core/contracts/`

---

## 1. Architectural Guardrails for External Integrations

To prevent vendor lock-in, maintain strict tenant isolation, and ensure high testability, core domain logic never depends directly on external vendor SDKs (OpenAI, pgvector, Docling, Chatwoot, Langfuse). Every external system interacts through a product-owned TypeScript interface.

### Invariants for All Contracts

1. **Workspace Context:** Every method call must receive a verified `workspaceId` as an explicit parameter or within its execution context.
2. **Runtime Validation:** All inputs and outputs across adapter boundaries must be validated with Zod schemas.
3. **No Tenancy Authority Leakage:** External services never dictate user identity, membership, workspace boundary, or authorization.
4. **Resilience:** Adapters must enforce bounded timeouts, maximum retries with exponential backoff, and normalize external errors into Baynun's standard `DomainException` taxonomy.

---

## 2. The 8 Core Adapter Contracts

```mermaid
flowchart TD
    subgraph IngestionPipeline ["Ingestion Pipeline"]
        Parser["1. IDocumentParser"] --> Embedding["2. IEmbeddingProvider"]
        Embedding --> VectorStore["3. IVectorStore"]
    end

    subgraph ChatPipeline ["Chat & Retrieval Pipeline"]
        VectorStore --> Reranker["4. IReranker"]
        Reranker --> ModelGateway["5. IModelGateway"]
        ModelGateway --> Tracing["6. ITraceProvider"]
    end

    subgraph GovernanceAndOps ["Governance & Operations"]
        ModelGateway --> Escalation["7. IEscalationProvider"]
        ModelGateway --> Evaluation["8. IEvaluationProvider"]
    end
```

---

### 2.1 `IDocumentParser` (Document Parsing & Structure Extraction)

#### Responsibilities

Extracts raw text, table structures, headings, page numbers, and reading-order metadata from binary files (PDF, DOCX, PPTX, XLSX) and web sources without polluting application memory.

#### Interface Contract

```ts
export interface DocumentChunkExtraction {
  content: string;
  pageNumber?: number;
  heading?: string;
  tableMarkdown?: string;
  metadata: Record<string, unknown>;
}

export interface ParseDocumentInput {
  workspaceId: string;
  sourceId: string;
  fileBuffer?: Buffer;
  storageUrl?: string;
  contentType: string;
  filename: string;
  maxPages?: number;
}

export interface ParseDocumentOutput {
  text: string;
  chunks: DocumentChunkExtraction[];
  totalPages: number;
  extractedTablesCount: number;
  contentHash: string;
  executionDurationMs: number;
}

export interface IDocumentParser {
  parse(input: ParseDocumentInput): Promise<ParseDocumentOutput>;
  supportsContentType(contentType: string): boolean;
}
```

- **Runtime Validation:** Enforces max file size (25MB default) and decompression ratio (< 20:1).
- **Timeouts & Retries:** Timeout 60s; retry max 2 with linear backoff.
- **Error Taxonomy:** `ParserUnsupportedFormatError`, `ParserDecompressionBombError`, `ParserTimeoutError`.
- **Replacement Procedure:** Primary implementation in Phase 1 uses pure-TS parser (`unpdf`); upgraded to containerized Docling (`DoclingParserAdapter`) in Phase 2 by changing the bound class in `@workspace/api/src/modules/knowledge/parser.ts`.

---

### 2.2 `IEmbeddingProvider` (Dense & Sparse Vector Generation)

#### Responsibilities

Generates high-dimensional dense embeddings and sparse lexical token weights for input queries and document chunks.

#### Interface Contract

```ts
export interface GenerateEmbeddingInput {
  workspaceId: string;
  texts: string[];
  model?: string;
  dimensions?: number;
  timeoutMs?: number;
}

export interface EmbeddingResult {
  embedding: number[];
  tokenCount: number;
}

export interface GenerateEmbeddingOutput {
  embeddings: EmbeddingResult[];
  model: string;
  totalTokens: number;
}

export interface IEmbeddingProvider {
  generateEmbeddings(
    input: GenerateEmbeddingInput,
  ): Promise<GenerateEmbeddingOutput>;
  getDimensions(): number;
}
```

- **Lexical Search Note:** The lexical leg uses PostgreSQL full-text search (`document_chunk.fts`, `tsvector`), so no sparse vectors are generated. Sparse BM25 vectors would only be needed for a dedicated store such as Qdrant, which is deferred ([ADR-004](decisions/ADR-004-vector-retrieval-hybrid-search.md)).
- **Timeouts & Retries:** Timeout 10s; retry max 3 with exponential jitter. With `timeoutMs` (a live reply's question, #982): that deadline, with one quick retry inside it.
- **Outage:** `EmbeddingProviderError.outage` is set for a timeout, a rate limit, a 5xx, a broken success response or no connection, and only then may a live reply fall back to `IVectorStore.searchText`, which returns a chunk only when one passage of it holds every content word of the question, and there are at least four.
- **Error Taxonomy:** `EmbeddingRateLimitError`, `EmbeddingContextLengthExceededError`, `EmbeddingProviderError`.
- **Replacement Procedure:** Swap `OpenAIEmbeddingAdapter` for `OllamaEmbeddingAdapter` or `CohereEmbeddingAdapter` via configuration.

---

### 2.3 `IVectorStore` (Hybrid Vector Storage & Retrieval)

#### Responsibilities

Indexes document chunk vectors with mandatory workspace and agent payload filters; executes dense vector (pgvector HNSW), PostgreSQL full-text, and hybrid Reciprocal Rank Fusion (RRF) search.

#### Interface Contract

```ts
export interface VectorPoint {
  id: string;
  vector: number[];
  sparseVector?: Record<number, number>;
  payload: {
    workspaceId: string;
    agentId: string;
    sourceId: string;
    chunkId: string;
    pageNumber?: number;
    content: string;
    createdAt: string;
  };
}

export interface VectorSearchQuery {
  workspaceId: string;
  agentId: string;
  denseVector: number[];
  sparseVector?: Record<number, number>;
  sourceIds?: string[];
  limit: number;
  scoreThreshold: number;
}

export interface VectorSearchResult {
  chunkId: string;
  score: number;
  content: string;
  pageNumber?: number;
  sourceId: string;
}

export interface IVectorStore {
  upsert(workspaceId: string, points: VectorPoint[]): Promise<void>;
  search(query: VectorSearchQuery): Promise<VectorSearchResult[]>;
  searchText(query: TextSearchQuery): Promise<VectorSearchResult[]>;
  deleteBySource(workspaceId: string, sourceId: string): Promise<void>;
  deleteByWorkspace(workspaceId: string): Promise<void>;
}
```

- **Security Invariant:** Any query where `query.workspaceId` is missing or empty MUST throw `UnscopedTenantVectorQueryError` immediately prior to network dispatch.
- **Timeouts & Retries:** Timeout 5s; retry max 2.
- **Replacement Procedure:** Default implementation is `createPgVectorStore` (`packages/api/src/modules/knowledge/vector-store.ts`): embeddings live in `document_chunk.embedding` (pgvector) next to the chunk text. A dedicated store (e.g. Qdrant) is deferred until scale requires it ([ADR-004](decisions/ADR-004-vector-retrieval-hybrid-search.md)) and would implement the identical interface.

---

### 2.4 `IReranker` (Semantic Re-ranking & Relevance Scoring)

#### Responsibilities

Performs cross-encoder scoring of retrieved candidate chunks against the user query to filter out false positives and compute precision grounding scores.

#### Interface Contract

```ts
export interface RerankCandidate {
  chunkId: string;
  content: string;
  initialScore: number;
}

export interface RerankInput {
  workspaceId: string;
  query: string;
  candidates: RerankCandidate[];
  topN: number;
  minScoreThreshold: number;
}

export interface RerankedResult {
  chunkId: string;
  relevanceScore: number;
  content: string;
}

export interface IReranker {
  rerank(input: RerankInput): Promise<RerankedResult[]>;
}
```

- **Timeouts & Retries:** Timeout 3s; retry max 1. Fallback to raw retrieval scores on failure.
- **Replacement Procedure:** Default is `PassThroughReranker` (calculates score from vector distance); optionally swaps to `CohereRerankerAdapter`.

---

### 2.5 `IModelGateway` (Model Execution & Streaming)

#### Responsibilities

Normalizes requests to LLM providers (OpenAI, Anthropic, Google Gemini), enforces token output budgets, handles rate limits, records prompt/completion tokens, and returns unified SSE token streams.

#### Interface Contract

```ts
export interface ModelMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface StreamGenerationInput {
  workspaceId: string;
  agentId: string;
  model: string;
  temperature: number;
  maxTokens: number;
  messages: ModelMessage[];
  systemInstructions: string;
  onFinish?: (metrics: {
    promptTokens: number;
    completionTokens: number;
    durationMs: number;
  }) => Promise<void>;
}

export interface StreamGenerationOutput {
  stream: ReadableStream<Uint8Array>;
  getMetrics: () => Promise<{
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
    latencyMs: number;
  }>;
}

export interface IModelGateway {
  streamText(input: StreamGenerationInput): Promise<StreamGenerationOutput>;
  calculateCost(
    model: string,
    promptTokens: number,
    completionTokens: number,
  ): number;
}
```

- **Resilience:** Automatic fallback from primary model to secondary model on HTTP 429/503.
- **Timeouts:** TTFT timeout 5s; stream idle timeout 15s.

---

### 2.6 `ITraceProvider` (AI Observability & Tracing)

#### Responsibilities

Captures distributed spans, token latencies, prompt versions, retrieved chunk IDs, user feedback, and metadata without recording sensitive PII.

#### Interface Contract

```ts
export interface TraceSpanInput {
  workspaceId: string;
  traceId: string;
  spanName: string;
  agentId: string;
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  model?: string;
  tokenCount?: { prompt: number; completion: number };
  durationMs: number;
  error?: Error;
}

export interface ITraceProvider {
  recordSpan(span: TraceSpanInput): Promise<void>;
  recordFeedback(
    traceId: string,
    score: number,
    comment?: string,
  ): Promise<void>;
}
```

- **Privacy Redaction:** Sensitive PII (emails, phone numbers, auth tokens) scrubbed before transmission.
- **Replacement Procedure:** Default implementation is `LangfuseTraceAdapter` using OpenTelemetry standards; falls back to `ConsoleTraceAdapter` in local dev.

---

### 2.7 `IEvaluationProvider` (RAG Grounding & Quality Evaluation)

#### Responsibilities

Executes automated RAG Triad evaluations (Context Relevance, Groundedness, Answer Relevance) on synthetic fixtures and live conversation samples.

#### Interface Contract

```ts
export interface EvaluationFixture {
  id: string;
  question: string;
  retrievedContext: string[];
  generatedAnswer: string;
  groundTruthAnswer?: string;
}

export interface EvaluationScoreResult {
  fixtureId: string;
  contextRelevance: number; // 0.00 to 1.00
  groundedness: number; // 0.00 to 1.00
  answerRelevance: number; // 0.00 to 1.00
  passed: boolean;
  refusalCompliant: boolean;
}

export interface IEvaluationProvider {
  evaluateFixture(fixture: EvaluationFixture): Promise<EvaluationScoreResult>;
  evaluateBatch(
    fixtures: EvaluationFixture[],
  ): Promise<EvaluationScoreResult[]>;
}
```

---

### 2.8 `IEscalationProvider` (Human Support Desk Handover)

#### Responsibilities

Syncs customer sessions to external support platforms (Chatwoot), mirrors messages bidirectionally, transfers conversation context as private notes, and manages resolution callbacks.

#### Interface Contract

```ts
export interface EscalationCustomer {
  visitorId: string;
  email?: string;
  name?: string;
}

export interface EscalationHandoffInput {
  workspaceId: string;
  conversationId: string;
  customer: EscalationCustomer;
  recentMessages: Array<{ role: string; content: string; timestamp: Date }>;
  reason: "user_request" | "frustration_detected" | "unsupported_query";
}

export interface EscalationHandoffOutput {
  externalConversationId: string;
  inboxId: string;
  status: "assigned" | "queued";
}

export interface IEscalationProvider {
  createHandoff(
    input: EscalationHandoffInput,
  ): Promise<EscalationHandoffOutput>;
  sendMessage(
    workspaceId: string,
    externalConversationId: string,
    message: string,
  ): Promise<void>;
  verifyWebhookSignature(signature: string, payload: string): boolean;
}
```

- **Security & Replay Defense:** Verifies cryptographic signature (`X-Chatwoot-Signature`) and enforces 5-minute timestamp validity.
- **Replacement Procedure:** Default implementation `ChatwootEscalationAdapter`. Swappable for `ZendeskEscalationAdapter` or `IntercomEscalationAdapter`.
