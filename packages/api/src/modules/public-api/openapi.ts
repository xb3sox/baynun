/**
 * The public API v1 contract, served at `GET /api/v1/openapi.json`. Mirrors
 * docs/api/public-v1.yaml (a test keeps paths, operationIds and schema names
 * in sync). Documentation only: v1.ts validates with zod.
 */

const errorResponse = (description: string) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/Error" } },
  },
});

export const PUBLIC_V1_OPENAPI = {
  openapi: "3.0.3",
  info: {
    title: "Wasil AI — Public API v1",
    version: "1.0.0",
    description:
      "REST chat for integrators: the widget's engine, non-streaming, one fresh conversation per call. Outbound webhooks are POSTed as `{ id, type, createdAt, workspaceId, data }` with `X-Wasil-Event-Id`, `X-Wasil-Event-Type` and `X-Wasil-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of '<t>.<raw body>'>`. The body and its id never change across retries; non-2xx answers are retried with exponential backoff and dead-lettered after 8 attempts.",
  },
  servers: [{ url: "https://app.wasil.ai" }, { url: "http://localhost:3000" }],
  tags: [{ name: "chat" }, { name: "meta" }],
  security: [{ bearerAuth: [] }],
  paths: {
    "/api/v1/messages": {
      post: {
        operationId: "sendPublicMessage",
        tags: ["chat"],
        summary: "Send a message to an agent (non-streaming)",
        description:
          "Requires an API key with the `messages:send` scope (an empty scope list is unrestricted). Rate-limited to 30 requests / 60s per client IP and per key, plus the workspace's own limits.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/SendMessageInput" },
            },
          },
        },
        responses: {
          "200": {
            description: "The agent's reply",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/SendMessageResult" },
              },
            },
          },
          "422": errorResponse("The body failed validation"),
          "401": errorResponse(
            "Missing, invalid or revoked key (`api.unauthorized`)",
          ),
          "403": errorResponse("Key lacks `messages:send` (`api.forbidden`)"),
          "404": errorResponse(
            "No agent with that publicId in the key's workspace",
          ),
          "409": errorResponse(
            "Agent not sendable (`AGENT_PAUSED`, `AGENT_ARCHIVED`)",
          ),
          "429": errorResponse("Rate limit or quota exceeded"),
          "502": errorResponse("The AI provider failed (`AI_PROVIDER`)"),
          "503": errorResponse("Rate limiting unavailable; retry shortly"),
        },
      },
    },
    "/api/v1/openapi.json": {
      get: {
        operationId: "getPublicOpenApi",
        tags: ["meta"],
        summary: "This contract, as JSON",
        security: [],
        responses: {
          "200": {
            description: "OpenAPI 3.0 document",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description:
          "`Authorization: Bearer wasil_…`. Keys are shown once, stored as a SHA-256 hash, scoped to one workspace and revocable.",
      },
    },
    schemas: {
      SendMessageInput: {
        type: "object",
        required: ["publicId", "message"],
        additionalProperties: false,
        properties: {
          publicId: {
            type: "string",
            minLength: 1,
            maxLength: 64,
            description: "The agent's id.",
          },
          message: { type: "string", minLength: 1, maxLength: 4000 },
          visitorId: { type: "string", minLength: 8, maxLength: 64 },
          language: { type: "string", enum: ["ar", "en"] },
        },
      },
      Citation: {
        type: "object",
        required: ["sourceId", "title"],
        properties: {
          sourceId: { type: "string" },
          title: { type: "string" },
        },
      },
      SendMessageResult: {
        type: "object",
        required: ["conversationId", "messageId", "answer", "citations"],
        properties: {
          conversationId: { type: "string", nullable: true },
          messageId: { type: "string", nullable: true },
          answer: { type: "string" },
          citations: {
            type: "array",
            items: { $ref: "#/components/schemas/Citation" },
            description: "Reserved; currently always empty.",
          },
        },
      },
      Error: {
        type: "object",
        required: ["code", "message"],
        properties: {
          code: { type: "string" },
          message: { type: "string" },
          status: { type: "integer" },
          timestamp: { type: "string", format: "date-time" },
          path: { type: "string" },
        },
      },
    },
  },
} as const;
