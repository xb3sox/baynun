"use client";

import { parseAsBoolean, useQueryState } from "nuqs";

/** Whether the test chat runs the draft (`?draft=true`, issue #1074). */
export const useTestDraft = () =>
  useQueryState("draft", parseAsBoolean.withDefault(false));
