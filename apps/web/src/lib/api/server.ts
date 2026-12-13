import { hc } from "hono/client";
import { headers } from "next/headers";

import { appRouter } from "@workspace/api";
import { createInProcessFetch } from "@workspace/api/utils";
import { ExecutionSide, Platform } from "@workspace/shared/constants";

import { executionCtx } from "./execution-context";
import { getBaseUrl } from "./utils";

import type { AppRouter } from "@workspace/api";

// In process, not over the public URL: the proxy in front of it would key
// every server render by the web server's own IP (one shared rate-limit
// bucket for all visitors). The API reads the visitor's forwarded headers.
export const { api } = hc<AppRouter>(getBaseUrl(), {
  fetch: createInProcessFetch(appRouter, executionCtx),
  headers: async () => ({
    ...Object.fromEntries((await headers()).entries()),
    "x-client-platform": `${Platform.WEB}-${ExecutionSide.SERVER}`,
  }),
});
