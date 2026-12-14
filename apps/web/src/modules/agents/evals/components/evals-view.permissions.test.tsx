// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MemberRole, roles } from "@workspace/auth";

import { ApiError } from "../../lib/api-error";
import { EvalsView } from "./evals-view";

import type {
  EvalRunDetail,
  EvalRunsOverview,
  EvalScenario,
} from "../lib/evals-api";
import type { AppRouter } from "@workspace/api";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

const state = vi.hoisted(() => ({
  role: "member",
  scenariosError: null as Error | null,
  latestRunStatus: "failed" as "running" | "passed" | "failed" | "errored",
  simulator: "fake" as "fake" | "live",
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${JSON.stringify(options)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org_1", slug: "acme" },
    activeMember: { role: state.role },
    isMemberLoading: false,
  }),
}));
// The real role table, without the auth client's runtime config.
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    organization: {
      checkRolePermission: ({
        permissions,
        role,
      }: {
        permissions: Record<string, string[]>;
        role: keyof typeof roles;
      }) => roles[role].authorize(permissions).success,
    },
  },
}));
vi.mock("../../hooks/use-api-error-text", () => ({
  useApiErrorText: () => (error: unknown) =>
    error instanceof Error ? `error:${error.message}` : "error",
}));

const SCENARIO: EvalScenario = {
  id: "scn_1",
  name: "Opening hours",
  persona: "A customer in a hurry",
  dialect: "saudi",
  goal: "Find out when the store opens",
  expectedOutcome: "answered",
  expectedAnswer: "9",
  openingMessage: null,
  maxTurns: 4,
};

const runSummary = () => ({
  id: "run_1",
  versionId: "ver_2",
  versionNumber: 2,
  status: state.latestRunStatus,
  simulator: state.simulator,
  scenarioCount: 1,
  passedCount: state.latestRunStatus === "passed" ? 1 : 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-01-01T00:01:00.000Z",
});

const overview = (): EvalRunsOverview => ({
  runs: [runSummary()],
  latestVersion: { id: "ver_2", versionNumber: 2 },
  blockPublishOnFailedEval: true,
  latestVersionPassed: state.latestRunStatus === "passed",
});

const detail = (): EvalRunDetail => ({
  ...runSummary(),
  results: [
    {
      scenarioId: "scn_1",
      name: "Opening hours",
      dialect: "saudi",
      expectedOutcome: "answered",
      goalReached: false,
      grounded: true,
      handedOff: false,
      passed: false,
      transcript: [
        { role: "customer", content: "متى تفتحون؟" },
        { role: "agent", content: "ما عندي معلومة عن هذا.", refused: true },
      ],
    },
  ],
});

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }),
  useMutation: () => ({ mutate: () => undefined, isPending: false }),
  useQuery: ({ queryKey }: { queryKey: readonly string[] }) => {
    const settled = { isPending: false, isError: false, error: null };
    if (queryKey[0] === "agent-eval-scenarios") {
      return state.scenariosError
        ? {
            isPending: false,
            isError: true,
            error: state.scenariosError,
            refetch: () => undefined,
          }
        : { ...settled, data: [SCENARIO] };
    }
    if (queryKey[0] === "agent-eval-runs") {
      return { ...settled, data: overview() };
    }
    return { ...settled, data: detail() };
  },
}));

const render = (role: string) => {
  state.role = role;
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<EvalsView agentId="agent_1" />);
  const controls = [...host.querySelectorAll("button")].map(
    (button) =>
      button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
  );
  const gate = host.querySelector('[role="switch"]');
  return { text: host.textContent ?? "", controls, host, gate };
};

const hasControl = (controls: string[], key: string) =>
  controls.some((control) => control.startsWith(key));

beforeEach(() => {
  state.scenariosError = null;
  state.latestRunStatus = "failed";
  state.simulator = "fake";
});

describe("EvalsView permissions", () => {
  it("shows a member the scenarios and results read-only", () => {
    const { text, controls, gate } = render(MemberRole.MEMBER);
    expect(text).toContain("Opening hours");
    expect(text).toContain("agents.evals.readOnly");
    expect(text).toContain("agents.evals.gate.ownerOnly");
    expect(hasControl(controls, "agents.evals.run.start")).toBe(false);
    expect(hasControl(controls, "agents.evals.scenarios.new")).toBe(false);
    expect(hasControl(controls, "agents.evals.scenarios.edit")).toBe(false);
    expect(hasControl(controls, "agents.evals.scenarios.delete")).toBe(false);
    // The gate is shown, but only the owner can flip it.
    expect(gate?.getAttribute("aria-checked")).toBe("true");
    expect(gate?.hasAttribute("data-disabled")).toBe(true);
    // The latest run's scored chat is visible to everyone.
    expect(text).toContain("agents.evals.result.goalMissed");
    expect(text).toContain("agents.evals.result.grounded");
  });

  it("lets an admin manage scenarios and runs, but not the publish gate", () => {
    const { text, controls, gate } = render(MemberRole.ADMIN);
    expect(text).not.toContain("agents.evals.readOnly");
    expect(hasControl(controls, "agents.evals.run.start")).toBe(true);
    expect(hasControl(controls, "agents.evals.scenarios.new")).toBe(true);
    expect(hasControl(controls, "agents.evals.scenarios.edit")).toBe(true);
    expect(hasControl(controls, "agents.evals.scenarios.delete")).toBe(true);
    expect(text).toContain("agents.evals.gate.ownerOnly");
    expect(gate?.hasAttribute("data-disabled")).toBe(true);
  });

  it("lets the owner flip the publish gate", () => {
    const { text, gate } = render(MemberRole.OWNER);
    expect(text).not.toContain("agents.evals.gate.ownerOnly");
    expect(gate?.hasAttribute("data-disabled")).toBe(false);
  });

  it("says whether the newest version passed, and when a run was offline", () => {
    const failed = render(MemberRole.OWNER);
    expect(failed.text).toContain('agents.evals.gate.notPassed:{"version":2}');
    expect(failed.text).toContain("agents.evals.run.offlineNote");

    state.latestRunStatus = "passed";
    state.simulator = "live";
    const passed = render(MemberRole.OWNER);
    expect(passed.text).toContain('agents.evals.gate.passed:{"version":2}');
    expect(passed.text).not.toContain("agents.evals.run.offlineNote");
  });

  it("disables the run button while a run plays", () => {
    state.latestRunStatus = "running";
    const { host } = render(MemberRole.ADMIN);
    const run = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("agents.evals.run.running"),
    );
    expect(run?.disabled).toBe(true);
  });

  it("says why the tests did not load and offers a retry (#128)", () => {
    state.scenariosError = new ApiError(500, undefined, "boom");
    const { host, controls } = render(MemberRole.OWNER);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("agents.evals.loadError");
    expect(alert?.textContent).toContain("error:boom");
    expect(controls).toEqual(["agents.retry"]);
  });
});
