import { appRouter } from "@workspace/api";

import { executionCtx } from "~/lib/api/execution-context";

const handler = (req: Request) => appRouter.fetch(req, undefined, executionCtx);

export {
  handler as GET,
  handler as POST,
  handler as OPTIONS,
  handler as PUT,
  handler as PATCH,
  handler as DELETE,
  handler as HEAD,
};
