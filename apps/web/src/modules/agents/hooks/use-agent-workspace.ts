"use client";

import { createContext, useContext } from "react";

import type { AgentDetail } from "../lib/api";

export interface AgentWorkspaceState {
  /** The agent and its newest version, once loaded. */
  readonly detail: AgentDetail | undefined;
  /** The version customers get; null while nothing is published. */
  readonly liveVersion: number | null;
  /** The live one too when the newest is the same as it. */
  readonly newestVersion: number | null;
  /** Edits that customers do not get yet, on an agent that is live. */
  readonly hasDraft: boolean;
  /**
   * "Publish changes" is the page's one filled button: this person may
   * publish and something waits. A page then shows its own as outline.
   */
  readonly publishWaiting: boolean;
  /** Opens the test chat beside the page (a sheet on small screens). */
  readonly openTest: () => void;
}

/** Outside an agent's pages (the first run, unit tests) nothing waits. */
const OUTSIDE: AgentWorkspaceState = {
  detail: undefined,
  liveVersion: null,
  newestVersion: null,
  hasDraft: false,
  publishWaiting: false,
  openTest: () => undefined,
};

export const AgentWorkspaceContext =
  createContext<AgentWorkspaceState>(OUTSIDE);

export const useAgentWorkspace = () => useContext(AgentWorkspaceContext);
