import { vi } from "vitest";

// Most suites create a workspace as a step, so none is asked to accept the
// agreement first. `agreement.test.ts` replaces this mock and tests it (#1031).
vi.mock("@workspace/shared/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/shared/constants")>()),
  CURRENT_AGREEMENT: null,
}));
