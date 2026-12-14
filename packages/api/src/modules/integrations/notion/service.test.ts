import { describe, expect, it } from "vitest";

import { isIntegrationSecretName } from "../../tools/secrets-vault";
import blocksChild from "./fixtures/blocks-child.json";
import blocksPage2 from "./fixtures/blocks-page-2.json";
import blocksPage from "./fixtures/blocks-page.json";
import page from "./fixtures/page.json";
import search from "./fixtures/search.json";
import token from "./fixtures/token.json";
import {
  blockToText,
  buildNotionAuthorizeUrl,
  createNotionState,
  exchangeNotionCode,
  listNotionPages,
  NOTION_ACCESS_TOKEN_SECRET,
  NOTION_VERSION,
  normalizeNotionPageId,
  readNotionPage,
  revokeNotionToken,
  verifyNotionState,
} from "./service";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../../core/safe-http";

const SECRET = "notion-state-secret-for-tests-only";
const PAGE_ID = "1a2b3c4d-0000-4000-8000-000000000001";

/** A fake Notion: no request leaves the process. */
function fakeNotion(
  handler: (input: SafeHttpRequestDispatchInput) => {
    status: number;
    body: unknown;
  },
): {
  deps: { safeHttpDeps: SafeHttpDeps };
  calls: SafeHttpRequestDispatchInput[];
} {
  const calls: SafeHttpRequestDispatchInput[] = [];
  return {
    calls,
    deps: {
      safeHttpDeps: {
        resolveDns: async () => [{ address: "208.103.161.1", family: 4 }],
        requestImpl: async (input) => {
          calls.push(input);
          const { status, body } = handler(input);
          return {
            status,
            headers: { "content-type": "application/json" },
            bodyBuffer: Buffer.from(JSON.stringify(body)),
          };
        },
      },
    },
  };
}

describe("Notion OAuth state", () => {
  it("round-trips a signed state", () => {
    const state = createNotionState(
      { workspaceId: "ws_1", userId: "user_1" },
      SECRET,
    );
    expect(verifyNotionState(state, SECRET)).toMatchObject({
      workspaceId: "ws_1",
      userId: "user_1",
    });
  });

  it("refuses a tampered, foreign or expired state", () => {
    const state = createNotionState(
      { workspaceId: "ws_1", userId: "user_1" },
      SECRET,
      0,
    );
    expect(() => verifyNotionState(state, SECRET)).toThrow(/invalid/);
    const fresh = createNotionState(
      { workspaceId: "ws_1", userId: "user_1" },
      SECRET,
    );
    expect(() => verifyNotionState(fresh, "another-secret-value")).toThrow(
      /invalid/,
    );
    const [payload, signature] = fresh.split(".");
    const forged = Buffer.from(
      JSON.stringify({
        workspaceId: "ws_2",
        userId: "user_1",
        nonce: "n",
        expiresAt: Date.now() + 60_000,
      }),
    ).toString("base64url");
    expect(() => verifyNotionState(`${forged}.${signature}`, SECRET)).toThrow(
      /invalid/,
    );
    expect(() => verifyNotionState(`${payload}`, SECRET)).toThrow(/invalid/);
  });

  it("builds the authorize URL", () => {
    const url = new URL(
      buildNotionAuthorizeUrl({
        clientId: "client-id",
        redirectUri: "https://app.example.com/api/integrations/notion/callback",
        state: "s",
      }),
    );
    expect(url.origin + url.pathname).toBe(
      "https://api.notion.com/v1/oauth/authorize",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client-id",
      response_type: "code",
      owner: "user",
      redirect_uri: "https://app.example.com/api/integrations/notion/callback",
      state: "s",
    });
  });
});

describe("Notion API (fixtures)", () => {
  it("exchanges the code with Basic auth", async () => {
    const { deps, calls } = fakeNotion(() => ({ status: 200, body: token }));
    const result = await exchangeNotionCode(
      {
        code: "code-1",
        redirectUri: "https://app.example.com/cb",
        clientId: "client-id",
        clientSecret: "client-secret",
      },
      deps,
    );
    expect(result).toEqual({
      accessToken: "secret_fixture_token",
      notionWorkspaceId: "notion-ws-fixture",
      notionWorkspaceName: "Acme Docs",
    });
    expect(calls[0]?.url.toString()).toBe(
      "https://api.notion.com/v1/oauth/token",
    );
    expect(calls[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from("client-id:client-secret").toString("base64")}`,
    );
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: "https://app.example.com/cb",
    });
  });

  it("fails the exchange when Notion refuses", async () => {
    const { deps } = fakeNotion(() => ({
      status: 400,
      body: { error: "invalid_grant" },
    }));
    await expect(
      exchangeNotionCode(
        { code: "c", redirectUri: "r", clientId: "i", clientSecret: "s" },
        deps,
      ),
    ).rejects.toThrow(/token exchange failed/);
  });

  it("lists shared pages, skipping databases", async () => {
    const { deps, calls } = fakeNotion(() => ({ status: 200, body: search }));
    const pages = await listNotionPages("secret_fixture_token", deps);
    expect(pages).toEqual([
      {
        id: PAGE_ID,
        title: "Return policy",
        url: "https://www.notion.so/Return-policy-1a2b3c4d000040008000000000000001",
        lastEditedAt: "2026-11-30T09:00:00.000Z",
      },
      {
        id: "1a2b3c4d-0000-4000-8000-000000000002",
        title: "Untitled",
        url: "https://www.notion.so/1a2b3c4d000040008000000000000002",
        lastEditedAt: "2026-11-29T09:00:00.000Z",
      },
    ]);
    expect(calls[0]?.headers.authorization).toBe("Bearer secret_fixture_token");
    expect(calls[0]?.headers["notion-version"]).toBe(NOTION_VERSION);
  });

  it("reads a page as text, following pages and nested blocks", async () => {
    const { deps, calls } = fakeNotion((input) => {
      const path = input.url.pathname;
      if (path === `/v1/pages/${PAGE_ID}`) return { status: 200, body: page };
      if (path === `/v1/blocks/${PAGE_ID}/children`) {
        return {
          status: 200,
          body: input.url.searchParams.get("start_cursor")
            ? blocksPage2
            : blocksPage,
        };
      }
      if (path === "/v1/blocks/b0000000-0000-4000-8000-000000000003/children") {
        return { status: 200, body: blocksChild };
      }
      return { status: 404, body: {} };
    });
    const result = await readNotionPage("secret_fixture_token", PAGE_ID, deps);
    expect(result.title).toBe("Return policy");
    expect(result.content).toBe(
      [
        "# Returns",
        "Items can be returned within 14 days.",
        "- Unused items",
        "  With tags attached",
        "- [x] Keep the receipt",
      ].join("\n"),
    );
    expect(calls.every((c) => c.url.hostname === "api.notion.com")).toBe(true);
  });

  it("reports a page that is not shared", async () => {
    const { deps } = fakeNotion(() => ({ status: 404, body: {} }));
    await expect(
      readNotionPage("secret_fixture_token", PAGE_ID, deps),
    ).rejects.toThrow(/not found/);
  });

  it("refuses a page id that is not one", async () => {
    const { deps, calls } = fakeNotion(() => ({ status: 200, body: page }));
    await expect(
      readNotionPage("secret_fixture_token", "../users", deps),
    ).rejects.toThrow(/Invalid Notion page id/);
    expect(calls).toHaveLength(0);
  });
});

describe("blockToText", () => {
  it("formats code and skips blocks without text", () => {
    expect(
      blockToText({
        id: "b",
        type: "code",
        code: { rich_text: [{ plain_text: "npm i" }] },
      }),
    ).toBe("```\nnpm i\n```");
    expect(blockToText({ id: "b", type: "image", image: {} })).toBeNull();
    expect(
      blockToText({ id: "b", type: "paragraph", paragraph: { rich_text: [] } }),
    ).toBeNull();
  });
});

describe("Notion vault secret", () => {
  it("is an integration secret, hidden from the owner's secrets list", () => {
    expect(isIntegrationSecretName(NOTION_ACCESS_TOKEN_SECRET)).toBe(true);
  });
});

describe("normalizeNotionPageId", () => {
  it("gives dashed and undashed forms of one id the same value", () => {
    expect(normalizeNotionPageId("1A2B3C4D000040008000000000000001")).toBe(
      PAGE_ID,
    );
    expect(normalizeNotionPageId(PAGE_ID)).toBe(PAGE_ID);
  });
});

describe("revokeNotionToken", () => {
  const input = {
    accessToken: "secret_fixture_token",
    clientId: "client-id",
    clientSecret: "client-secret",
  };

  it("revokes with Basic auth", async () => {
    const { deps, calls } = fakeNotion(() => ({ status: 200, body: {} }));
    await expect(revokeNotionToken(input, deps)).resolves.toBe(true);
    expect(calls[0]?.url.pathname).toBe("/v1/oauth/revoke");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      token: "secret_fixture_token",
    });
  });

  it("reports false when Notion refuses or is unreachable", async () => {
    const refused = fakeNotion(() => ({ status: 400, body: {} }));
    await expect(revokeNotionToken(input, refused.deps)).resolves.toBe(false);
    const down = {
      safeHttpDeps: {
        resolveDns: async () => [{ address: "208.103.161.1", family: 4 }],
        requestImpl: async () => {
          throw new Error("ECONNRESET");
        },
      },
    };
    await expect(revokeNotionToken(input, down)).resolves.toBe(false);
  });
});
