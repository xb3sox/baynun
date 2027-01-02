import { execSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { authStatePath } from "../constants";
import { ensureHomeWorkspace } from "./home-workspace";

import type { FullConfig } from "@playwright/test";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const authDir = path.dirname(authStatePath);

// The web server command migrates first when Playwright starts it. This runs
// again (a no-op then) for a reused or external server, and seeds the users.
export default async (config: FullConfig) => {
  mkdirSync(authDir, { recursive: true });

  execSync("pnpm -F @workspace/db db:migrate", {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });

  execSync("pnpm -F @workspace/auth db:seed", {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });

  const { baseURL } = config.projects[0]?.use ?? {};
  if (!baseURL) throw new Error("No baseURL in the Playwright config");
  await ensureHomeWorkspace(baseURL);
};
