"use client";

import { parseAsStringLiteral, useQueryState } from "nuqs";

import { DEPLOY_TABS } from "../lib/deploy";

const TAB = parseAsStringLiteral(DEPLOY_TABS)
  .withDefault("install")
  // Its tabs stand among the agent's pages: Back returns to the last one.
  .withOptions({ history: "push" });

/** The open page of Deploy, in the address: the header and the page read it. */
export const useDeployTab = () => useQueryState("tab", TAB);
