import { expect, type Page } from "@playwright/test";

import { pathsConfig } from "~/config/paths";

import { localized } from "../constants";
import { deleteOrganization } from "./organization";

export interface E2eWorkspace {
  id: string;
  agentId: string;
  agentSlug: string;
  slug: string;
  routes: ReturnType<typeof pathsConfig.dashboard.organization>;
}

/**
 * A fresh workspace and one agent through the API, removed afterwards (in
 * `finally`, so a failing test leaves nothing behind). Same flow the shell
 * spec uses. The letter tiles take their colour from the name: `hasFixedNames`
 * keeps the random id out of it, for specs that compare colours.
 */
export const withWorkspace = async (
  page: Page,
  label: string,
  run: (workspace: E2eWorkspace) => Promise<void>,
  { hasFixedNames = false }: { hasFixedNames?: boolean } = {},
) => {
  await page.goto(localized("/"));
  const runId = Date.now().toString(36) + Math.floor(Math.random() * 1e3);
  const slug = `e2e-${label}-${runId}`;
  const nameId = hasFixedNames ? "visual" : runId;
  const origin = new URL(page.url()).origin;
  const created = await page.request.post("/api/auth/organization/create", {
    data: { name: `E2E ${label} ${nameId}`, slug },
    headers: { origin },
  });
  expect(
    created.ok(),
    `create organization: ${created.status()} ${await created.text()}`,
  ).toBe(true);
  const { id } = (await created.json()) as { id: string };
  try {
    const agentSlug = `${label}-${runId}`;
    const agent = await page.request.post(`/api/organizations/${id}/agents`, {
      data: { name: `Bot ${nameId}`, slug: agentSlug },
      headers: { origin },
    });
    expect(agent.status()).toBe(201);
    const agentId = ((await agent.json()) as { agent: { id: string } }).agent
      .id;
    await run({
      id,
      agentId,
      agentSlug,
      slug,
      routes: pathsConfig.dashboard.organization(slug),
    });
  } finally {
    await deleteOrganization(page, slug);
  }
};

/** Writes through the inbox API as the signed-in owner (labels, canned replies). */
export const postInbox = async (
  page: Page,
  workspaceId: string,
  path: string,
  data: Record<string, string>,
  status = 201,
) => {
  const origin = new URL(page.url()).origin;
  const res = await page.request.post(
    `/api/organizations/${workspaceId}/inbox/${path}`,
    { data, headers: { origin } },
  );
  expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(status);
};
