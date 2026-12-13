import { after } from "next/server";

import type { appRouter } from "@workspace/api";

// Same as hono/vercel `handle`, plus an execution context whose `waitUntil`
// is Next.js `after`, so post-response work (WhatsApp AI turns) is kept alive
// until it finishes.
export const executionCtx: NonNullable<Parameters<typeof appRouter.fetch>[2]> =
  {
    waitUntil: (promise) => after(() => promise),
    passThroughOnException: () => undefined,
    props: undefined,
  };
