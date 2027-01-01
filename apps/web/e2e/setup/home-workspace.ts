import { request } from "@playwright/test";

import { e2eUser } from "../constants";

const SLUG = "e2e-home";

/**
 * The seeded test person owns nothing, and someone without a workspace starts
 * at the set-up instead of the workspace list. Give them one with an agent,
 * before any project runs: the specs sign in and expect the list.
 */
export const ensureHomeWorkspace = async (baseURL: string) => {
  const api = await request.newContext({
    baseURL,
    extraHTTPHeaders: { origin: new URL(baseURL).origin },
  });
  const post = async (url: string, data: object) => {
    const response = await api.post(url, { data });
    if (!response.ok()) {
      throw new Error(`${url}: ${response.status()} ${await response.text()}`);
    }
    return (await response.json()) as { id: string };
  };

  try {
    await post("/api/auth/sign-in/email", {
      email: e2eUser.email,
      password: e2eUser.password,
    });
    const list = await api.get("/api/auth/organization/list");
    if (!list.ok()) throw new Error(`organization list: ${list.status()}`);
    const workspaces = (await list.json()) as { slug: string }[];
    if (workspaces.some(({ slug }) => slug === SLUG)) return;

    const { id } = await post("/api/auth/organization/create", {
      name: "E2E home",
      slug: SLUG,
    });
    await post(`/api/organizations/${id}/agents`, {
      name: "Home bot",
      slug: "home-bot",
    });
  } finally {
    await api.dispose();
  }
};
