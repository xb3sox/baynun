# Baynun — Product-Owned Adapter Contracts & Interfaces

Purpose: adapter interfaces the product owns. Last reviewed: 2026-12-23.

**Package Location:** `@workspace/api/src/modules/core/contracts/`

---

## 1. Architectural Guardrails for External Integrations

To prevent vendor lock-in, maintain strict tenant isolation, and ensure high testability, core domain logic never depends directly on external vendor SDKs (OpenAI, pgvector, unpdf, Chatwoot, OpenTelemetry). Every external system interacts through a product-owned TypeScript interface.

### Invariants for All Contracts

1. **Workspace Context:** Every method call must receive a verified `workspaceId` as an explicit parameter or within its execution context.
2. **Runtime Validation:** All inputs and outputs across adapter boundaries must be validated with Zod schemas.
3. **No Tenancy Authority Leakage:** External services never dictate user identity, membership, workspace boundary, or authorization.
4. **Resilience:** Adapters must enforce bounded timeouts, maximum retries with exponential backoff, and normalize external errors into Baynun's standard `DomainException` taxonomy.

---

## 2. The 8 Core Adapter Contracts

The code in the contracts folder is the source of truth; the blocks below are a summary. A ninth contract, `IWebSearchProvider` (`web-search.ts`), covers web search and page reads.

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
  signal?: AbortSignal;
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

- **Runtime Validation:** Max file size 25 MB and extracted text 50 MB. There is no compression-ratio check.
- **Timeouts & Retries:** Timeout 60s; retry max 2 with linear backoff.
- **Error Taxonomy:** `ParserUnsupportedFormatError`, `ParserDecompressionBombError`, `ParserTimeoutError`.
- **Replacement Procedure:** Default implementation is `createUnpdfDocumentParser` (`packages/api/src/modules/knowledge/parser.ts`), pure TypeScript. Another parser would implement the same interface.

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
- **Timeouts & Retries:** 10 s in total, with the AI SDK's default of 2 retries inside it. With `timeoutMs` (a live reply's question, #982): that deadline, with one quick retry inside it.
- **Outage:** `EmbeddingProviderError.outage` is set for a timeout, a rate limit, a 5xx, a broken success response or no connection, and only then may a live reply fall back to `IVectorStore.searchText`, which returns a chunk only when one passage of it holds every content word of the question, and there are at least four.
- **Error Taxonomy:** Every failure of the provider call is an `EmbeddingProviderError`; `outage.reason` is `timeout`, `rate_limit` or `unavailable`, and unset for anything else (a rejected key, a bad request, a wrong vector size). Without `timeoutMs` it is also unset when the 10 s run out while the SDK waits to retry.
- **Replacement Procedure:** An OpenAI-compatible server or another model needs configuration, not code; it must return 1,536 dimensions. A provider with its own API needs an `IEmbeddingProvider` returned from `createDefaultEmbeddingProvider` (`packages/api/src/modules/knowledge/embeddings.ts`) and its own origin in `packages/api/src/modules/ai/provider.ts`. Either way, re-embed existing knowledge: retrieval refuses vectors from another model or endpoint ([runbook](runbooks/embedding-dimension-migration.md)).

---

### 2.3 `IVectorStore` (Hybrid Vector Storage & Retrieval)

#### Responsibilities

Indexes document chunk vectors with mandatory workspace and agent payload filters; executes dense vector (pgvector HNSW), PostgreSQL full-text, and hybrid Reciprocal Rank Fusion (RRF) search.

#### Interface Contract

```ts
export interface VectorPoint {
  id: string;
  vector: number[];
  payload: {
    workspaceId: string;
    agentId: string;
    sourceId: string;
    chunkId: string;
    pageNumber?: number;
    heading?: string;
    content: string;
    createdAt: string;
  };
}

export interface VectorSearchQuery {
  workspaceId: string;
  agentId: string;
  denseVector: number[];
  queryText?: string;
  sourceIds?: string[];
  embeddingModel?: string;
  limit: number;
  scoreThreshold: number;
}

export interface VectorSearchResult {
  chunkId: string;
  score: number;
  denseScore?: number;
  content: string;
  pageNumber?: number;
  heading?: string;
  sourceName?: string;
  sourceDate?: string;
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

- **Timeouts:** Live replies wait 1.5s (`RERANK_TIMEOUT_MS`, `retrieval/rerank.ts`), then keep the vector order.
- **Replacement Procedure:** `createDefaultReranker` (`retrieval/default-reranker.ts`). Off by default: `createPassThroughReranker` orders by vector score. `RETRIEVAL_RERANKER=llm|embedding` selects a model reranker.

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
  abortSignal?: AbortSignal;
  fallbackModel?: string;
  cascadeModel?: string;
  tools?: ToolSet;
  maxSteps?: number;
  // Reply checks and metering callbacks: see model-gateway.ts.
}

export interface StreamGenerationOutput {
  toUIMessageStreamResponse: () => Response;
  textStream: AsyncIterable<string>;
  getMetrics: () => Promise<{
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
    latencyMs: number;
  }>;
}

export interface IModelGateway {
  streamText(input: StreamGenerationInput): Promise<StreamGenerationOutput>;
  generateText?(input: TextGenerationInput): Promise<TextGenerationOutput>;
  calculateCost(
    model: string,
    promptTokens: number,
    completionTokens: number,
  ): number;
}
```

- **Resilience:** `fallbackModel` answers when the call to `model` fails before streaming.
- **Timeouts:** 45s of provider silence or 180s in total ends the turn (`chat/model-gateway.ts`).

---

### 2.6 `ITraceProvider` (AI Observability & Tracing)

#### Responsibilities

Records spans (tokens, latency, model, metadata) and user feedback. Some PII patterns are scrubbed first (see below).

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
  errorMessage?: string;
}

export interface ITraceProvider {
  recordSpan(span: TraceSpanInput): Promise<void>;
  recordFeedback(
    workspaceId: string,
    traceId: string,
    score: number,
    comment?: string,
  ): Promise<void>;
}
```

- **Privacy Redaction:** Regex patterns replace emails, card numbers, some phone formats, `sk-` keys and `Bearer` tokens before a span is logged or exported (`scrubPii`). Names and other PII are not masked.
- **Replacement Procedure:** Default implementation is `createTraceProvider` (`core/adapters/trace-adapter.ts`): it logs each span and emits an OpenTelemetry span, sent over OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

---

### 2.7 `IEvaluationProvider` (RAG Grounding & Quality Evaluation)

#### Responsibilities

Executes automated RAG Triad evaluations (Context Relevance, Groundedness, Answer Relevance) on synthetic fixtures and live conversation samples.

#### Interface Contract

```ts
export interface EvaluationFixture {
  workspaceId: string;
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

Hands a conversation to a human: the built-in inbox, Chatwoot, or a helpdesk (Zendesk, HubSpot, Freshdesk).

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
  attachments?: EscalationAttachment[];
  reason: "user_request" | "frustration_detected" | "unsupported_query";
}

export interface EscalationHandoffOutput {
  externalConversationId: string;
  inboxId: string;
  status: "assigned" | "queued";
  onlineAgents?: number;
  available?: boolean;
}

export interface IEscalationProvider {
  readonly kind?: "builtin" | "external" | "helpdesk";
  checkAvailability(workspaceId: string): Promise<EscalationAvailability>;
  createHandoff(
    input: EscalationHandoffInput,
  ): Promise<EscalationHandoffOutput>;
  sendMessage(
    workspaceId: string,
    externalConversationId: string,
    message: string,
    attachments?: EscalationAttachment[],
  ): Promise<void>;
  verifyWebhookSignature(
    signature: string,
    payload: string,
    timestampHeader?: string,
  ): boolean;
}
```

- **Security & Replay Defense:** The Chatwoot webhook verifies `X-Chatwoot-Signature` (HMAC) and a 5-minute timestamp window.
- **Replacement Procedure:** `createDefaultEscalationProvider` (`escalation/builtin-adapter.ts`) uses Chatwoot when it is fully configured, else the built-in inbox. Helpdesk adapters are in `escalation/`.
