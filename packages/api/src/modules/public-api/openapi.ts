/**
 * The public API v1 contract, served at `GET /api/v1/openapi.json`. Mirrors
 * docs/api/public-v1.yaml (a test keeps paths, operationIds and schema names
 * in sync). Documentation only: v1.ts validates with zod.
 */

import { BRAND } from "@workspace/shared/constants";

const errorResponse = (description: string) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/Error" } },
  },
});

export const PUBLIC_V1_OPENAPI = {
  openapi: "3.0.3",
  info: {
    title: `${BRAND.name} AI — Public API v1`,
    version: "1.1.0",
    description:
      "REST chat for integrators: the widget's engine, non-streaming, one fresh conversation per call. Outbound webhooks are POSTed as `{ id, type, createdAt, workspaceId, data }` with `X-Baynun-Event-Id`, `X-Baynun-Event-Type` and `X-Baynun-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of '<t>.<raw body>'>`. The body and its id never change across retries; non-2xx answers are retried with exponential backoff and dead-lettered after 8 attempts.",
  },
  servers: [{ url: BRAND.appUrl }, { url: "http://localhost:3000" }],
  tags: [
    { name: "chat" },
    { name: "hooks" },
    { name: "knowledge" },
    { name: "meta" },
  ],
  security: [{ bearerAuth: [] }],
  paths: {
    "/api/v1/messages": {
      post: {
        operationId: "sendPublicMessage",
        tags: ["chat"],
        summary: "Send a message to an agent (non-streaming)",
        description:
          "Requires an API key with the `messages:send` scope (a legacy key with an empty scope list has only this one). Rate-limited to 30 requests / 60s per key, plus the workspace's own limits.",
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
    "/api/v1/me": {
      get: {
        operationId: "getPublicMe",
        tags: ["meta"],
        summary: "The key's workspace and scopes (connection test)",
        responses: {
          "200": {
            description: "The workspace this key belongs to",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Me" },
              },
            },
          },
          "401": errorResponse("Missing, invalid or revoked key"),
        },
      },
    },
    "/api/v1/agents": {
      get: {
        operationId: "listPublicAgents",
        tags: ["meta"],
        summary: "The workspace's agents (not archived), by name",
        responses: {
          "200": {
            description: "Up to 100 agents",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/AgentList" },
              },
            },
          },
          "401": errorResponse("Missing, invalid or revoked key"),
        },
      },
    },
    "/api/v1/hooks": {
      post: {
        operationId: "subscribeHook",
        tags: ["hooks"],
        summary: "Subscribe a URL to events (REST hook)",
        description:
          "Requires `webhooks:manage`. Creates a webhook endpoint (shown in Settings → Integrations) and returns its signing secret once. Counts toward the workspace's 10 endpoints.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/SubscribeHookInput" },
            },
          },
        },
        responses: {
          "201": {
            description: "Subscribed",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Hook" },
              },
            },
          },
          "400": errorResponse("URL not HTTPS or not public"),
          "401": errorResponse("Missing, invalid or revoked key"),
          "403": errorResponse("Key lacks `webhooks:manage`"),
          "409": errorResponse("Endpoint limit reached"),
          "422": errorResponse("The body failed validation"),
        },
      },
    },
    "/api/v1/hooks/{hookId}": {
      delete: {
        operationId: "unsubscribeHook",
        tags: ["hooks"],
        summary: "Unsubscribe (delete) a REST hook",
        parameters: [
          {
            name: "hookId",
            in: "path",
            required: true,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Deleted",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { deleted: { type: "boolean" } },
                },
              },
            },
          },
          "401": errorResponse("Missing, invalid or revoked key"),
          "403": errorResponse("Key lacks `webhooks:manage`"),
          "404": errorResponse("No such hook in the key's workspace"),
        },
      },
    },
    "/api/v1/hooks/sample": {
      get: {
        operationId: "getHookSample",
        tags: ["hooks"],
        summary: "A sample event, as delivered (for field mapping)",
        parameters: [
          {
            name: "event",
            in: "query",
            required: true,
            schema: { $ref: "#/components/schemas/EventType" },
          },
        ],
        responses: {
          "200": {
            description: "One sample event in an array",
            content: {
              "application/json": {
                schema: {
                  type: "array",
                  items: { $ref: "#/components/schemas/WebhookEvent" },
                },
              },
            },
          },
          "401": errorResponse("Missing, invalid or revoked key"),
          "422": errorResponse("Unknown event type"),
        },
      },
    },
    "/api/v1/knowledge/text": {
      post: {
        operationId: "addKnowledgeText",
        tags: ["knowledge"],
        summary: "Add text to an agent's knowledge",
        description:
          "Requires `knowledge:write`. Queues the text for indexing as a new source; plan source and storage limits apply.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/AddKnowledgeTextInput" },
            },
          },
        },
        responses: {
          "202": {
            description: "Queued for indexing",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/KnowledgeQueued" },
              },
            },
          },
          "400": errorResponse("Source limit reached"),
          "401": errorResponse("Missing, invalid or revoked key"),
          "402": errorResponse("Storage quota reached"),
          "403": errorResponse("Key lacks `knowledge:write`"),
          "404": errorResponse("No agent with that id in the key's workspace"),
          "422": errorResponse("The body failed validation"),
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
          "`Authorization: Bearer baynun_…`. Keys are shown once, stored as a SHA-256 hash, scoped to one workspace and revocable.",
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
      Me: {
        type: "object",
        required: ["workspace", "scopes"],
        properties: {
          workspace: {
            type: "object",
            properties: { id: { type: "string" }, name: { type: "string" } },
          },
          scopes: { type: "array", items: { type: "string" } },
        },
      },
      AgentList: {
        type: "object",
        required: ["agents"],
        properties: {
          agents: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "string" },
                status: { type: "string" },
              },
            },
          },
        },
      },
      EventType: {
        type: "string",
        description:
          "message.created: the agent answered a message sent through this API. Customer chats do not fire it; conversation.created does.",
        enum: [
          "message.created",
          "conversation.created",
          "conversation.handed_off",
          "conversation.resolved",
          "lead.created",
        ],
      },
      SubscribeHookInput: {
        type: "object",
        required: ["url", "events"],
        additionalProperties: false,
        properties: {
          url: { type: "string", format: "uri", maxLength: 2048 },
          events: {
            type: "array",
            minItems: 1,
            items: { $ref: "#/components/schemas/EventType" },
          },
          description: { type: "string", maxLength: 200 },
        },
      },
      Hook: {
        type: "object",
        required: ["id", "url", "events", "secret"],
        properties: {
          id: { type: "string" },
          url: { type: "string" },
          events: {
            type: "array",
            items: { $ref: "#/components/schemas/EventType" },
          },
          secret: {
            type: "string",
            description: "Signing secret (`whsec_…`), returned once.",
          },
        },
      },
      WebhookEvent: {
        type: "object",
        required: ["id", "type", "createdAt", "workspaceId", "data"],
        properties: {
          id: { type: "string" },
          type: { $ref: "#/components/schemas/EventType" },
          createdAt: { type: "string", format: "date-time" },
          workspaceId: { type: "string" },
          data: { type: "object" },
        },
      },
      AddKnowledgeTextInput: {
        type: "object",
        required: ["agentId", "name", "text"],
        additionalProperties: false,
        properties: {
          agentId: { type: "string", minLength: 1, maxLength: 64 },
          name: { type: "string", minLength: 1 },
          text: { type: "string", minLength: 1 },
        },
      },
      KnowledgeQueued: {
        type: "object",
        required: ["sourceId", "jobId", "status"],
        properties: {
          sourceId: { type: "string" },
          jobId: { type: "string" },
          status: { type: "string", enum: ["queued"] },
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
