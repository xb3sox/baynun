import type { AgentTab } from "./playground";

/**
 * Whether the test chat stays open beside the agent's pages. Remembered per
 * user in a cookie, so the server can keep its place on the first paint (same
 * approach as the inbox contact panel).
 */
const PREFIX = "agent_test_dock";
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Cookie names allow no separators; user ids are plain alphanumerics. */
export const testDockCookie = (userId: string) =>
  `${PREFIX}_${userId.replace(/[^A-Za-z0-9_-]/g, "")}`;

/** The user's choice, or null when they never opened or closed it. */
export const readTestDock = (value: string | undefined): boolean | null =>
  value === "open" ? true : value === "closed" ? false : null;

export const testDockCookieString = (name: string, isOpen: boolean) =>
  `${name}=${isOpen ? "open" : "closed"}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;

/**
 * - `none`: the page is a chat, runs its own tests or shows a preview.
 * - `sheet`: the page needs the whole width.
 * - `open` and `closed`: beside the page, and how it starts.
 */
export const TEST_DOCK: Record<AgentTab, "none" | "sheet" | "open" | "closed"> =
  {
    test: "none",
    knowledge: "closed",
    // These edits only show in a reply.
    behaviour: "open",
    flows: "sheet",
    actions: "closed",
    evals: "none",
    deploy: "none",
    releases: "none",
    settings: "open",
  };
