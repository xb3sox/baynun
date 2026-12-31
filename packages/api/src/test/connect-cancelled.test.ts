/**
 * Issue #1079: a connect cancelled or refused at Salla, Zid, Notion or Google
 * brings the browser back to the page it started from, with a flag the page
 * explains, never an API error or the provider's own text.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { createConnectorState } from "../modules/integrations/connector-oauth-state";
import { setGoogleDriveKnowledgeForTest } from "../modules/integrations/google-drive/router";
import { setNotionKnowledgeForTest } from "../modules/integrations/notion/router";
import { createSallaState } from "../modules/integrations/salla/service";
import { createZidState } from "../modules/integrations/zid/service";

const SECRET = vi.hoisted(() => {
  const secret = "connect-cancelled-client-secret-for-tests";
  for (const name of ["SALLA", "ZID", "NOTION", "GOOGLE_DRIVE"]) {
    process.env[`${name}_CLIENT_ID`] = "client-test";
    process.env[`${name}_CLIENT_SECRET`] = secret;
  }
  return secret;
});

const ORIGIN = "http://localhost:3000";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const WORKSPACE_ID = `connect-cancel-${RUN_ID}`;
const STORE_PAGE = `/dashboard/${WORKSPACE_ID}/settings/integrations`;
const KNOWLEDGE_PAGE = "/dashboard/acme/agents/a1/knowledge";
const PROVIDER_TEXT = "raw-provider-words";

const storeInput = { workspaceId: WORKSPACE_ID, userId: "user-1" };
const connectorInput = { ...storeInput, returnPath: KNOWLEDGE_PAGE };

const CONNECTS = [
  {
    path: "salla",
    flag: "salla",
    startPage: STORE_PAGE,
    state: (now?: number) => createSallaState(storeInput, SECRET, now),
  },
  {
    path: "zid",
    flag: "zid",
    startPage: STORE_PAGE,
    state: (now?: number) => createZidState(storeInput, SECRET, now),
  },
  {
    path: "notion",
    flag: "notion",
    startPage: KNOWLEDGE_PAGE,
    state: (now?: number) => createConnectorState(connectorInput, SECRET, now),
  },
  {
    path: "google-drive",
    flag: "google_drive",
    startPage: KNOWLEDGE_PAGE,
    state: (now?: number) => createConnectorState(connectorInput, SECRET, now),
  },
];

/** A browser sent to `target`, with none of the provider's words. */
const back = (target: string) => ({
  status: 302,
  target,
  hasProviderText: false,
});

/** The provider sending the browser back: a navigation, not an API call. */
const comeBack = (path: string, query: Record<string, string>) =>
  appRouter.request(
    `${ORIGIN}/api/integrations/${path}/callback?${new URLSearchParams(query)}`,
    { headers: { accept: "text/html,application/xhtml+xml" } },
  );

beforeAll(async () => {
  setNotionKnowledgeForTest({ enabled: true });
  setGoogleDriveKnowledgeForTest({ enabled: true });
  await db.insert(organization).values({
    id: WORKSPACE_ID,
    name: WORKSPACE_ID,
    slug: WORKSPACE_ID,
    createdAt: new Date(),
  });
});

afterAll(async () => {
  setNotionKnowledgeForTest({ enabled: null });
  setGoogleDriveKnowledgeForTest({ enabled: null });
  await db.delete(organization).where(eq(organization.id, WORKSPACE_ID));
});

describe.each(CONNECTS)(
  "connecting $path (#1079)",
  ({ path, flag, startPage, state }) => {
    /** Where the browser lands, and whether the provider's words got through. */
    const landing = async (res: Response) => {
      const location = new URL(res.headers.get("location") ?? "", ORIGIN);
      return {
        status: res.status,
        target: `${location.pathname}${location.search}`,
        hasProviderText: (location.href + (await res.text())).includes(
          PROVIDER_TEXT,
        ),
      };
    };

    it("returns to the starting page when the owner cancels", async () => {
      const res = await comeBack(path, {
        error: "access_denied",
        error_description: PROVIDER_TEXT,
        state: state(),
      });
      expect(await landing(res)).toEqual(
        back(`${startPage}?${flag}=cancelled`),
      );
    });

    it("returns there when the provider reports another error", async () => {
      const res = await comeBack(path, {
        error: PROVIDER_TEXT,
        state: state(),
      });
      expect(await landing(res)).toEqual(back(`${startPage}?${flag}=failed`));
    });

    it("returns there when the callback itself fails", async () => {
      // No session: the connect cannot be completed, expired state or not.
      for (const stale of [state(), state(0)]) {
        const res = await comeBack(path, { code: "c", state: stale });
        expect(await landing(res)).toEqual(back(`${startPage}?${flag}=failed`));
      }
    });

    it("goes to the dashboard for a state we did not sign", async () => {
      const res = await comeBack(path, {
        error: "access_denied",
        state: `${state().split(".")[0]}.forged`,
      });
      expect(await landing(res)).toEqual(back(`/dashboard?${flag}=cancelled`));
    });
  },
);
