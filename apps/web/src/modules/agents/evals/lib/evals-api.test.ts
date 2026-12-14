import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../lib/api-error";
import {
  draftFromScenario,
  draftFromTemplate,
  emptyScenarioDraft,
  fetchEvalRuns,
  isRunActive,
  SCENARIO_TEMPLATES,
  scenarioPayload,
  setPublishGate,
  startEvalRun,
  validateScenarioDraft,
} from "./evals-api";

import type { AppRouter } from "@workspace/api";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const run = {
  id: "run_1",
  versionId: "ver_2",
  versionNumber: 2,
  status: "passed",
  simulator: "fake",
  scenarioCount: 2,
  passedCount: 2,
  startedBy: "usr_1",
  createdAt: "2026-12-09T10:00:00.000Z",
  completedAt: "2026-12-09T10:00:05.000Z",
};

describe("scenario drafts", () => {
  it("requires a name, a persona and a goal", () => {
    expect(validateScenarioDraft(emptyScenarioDraft())).toEqual({
      name: "required",
      persona: "required",
      goal: "required",
    });
    expect(
      validateScenarioDraft({
        ...emptyScenarioDraft(),
        name: "Hours",
        persona: "A parent",
        goal: " When do you open? ",
      }),
    ).toEqual({});
  });

  it("sends trimmed text and empty optional fields as null", () => {
    expect(
      scenarioPayload({
        ...emptyScenarioDraft(),
        name: "  Hours ",
        persona: "A parent",
        goal: "When do you open?",
        expectedAnswer: "  ",
        openingMessage: " مرحبا ",
        maxTurns: 3,
      }),
    ).toEqual({
      name: "Hours",
      persona: "A parent",
      dialect: "saudi",
      goal: "When do you open?",
      expectedOutcome: "answered",
      expectedAnswer: null,
      openingMessage: "مرحبا",
      maxTurns: 3,
    });
  });

  it("leaves a replayed case's opening message and turns to the customer (issue #611)", () => {
    const payload = scenarioPayload({
      ...emptyScenarioDraft(),
      name: "Rated bad",
      persona: "A real customer",
      goal: "Hours?",
      openingMessage: "Hours?",
      maxTurns: 2,
      replayed: true,
    });
    expect(payload).not.toHaveProperty("openingMessage");
    expect(payload).not.toHaveProperty("maxTurns");
  });

  it("round-trips a stored scenario", () => {
    expect(
      draftFromScenario({
        id: "scn_1",
        name: "Hours",
        persona: "A parent",
        dialect: "gulf",
        goal: "Opening hours",
        expectedOutcome: "declined",
        expectedAnswer: null,
        openingMessage: "هلا",
        maxTurns: 2,
      }),
    ).toEqual({
      name: "Hours",
      persona: "A parent",
      dialect: "gulf",
      goal: "Opening hours",
      expectedOutcome: "declined",
      expectedAnswer: "",
      openingMessage: "هلا",
      maxTurns: 2,
      replayed: false,
    });
  });

  it("fills a template from the translated copy and the template's dialect", () => {
    const human = SCENARIO_TEMPLATES.find((tpl) => tpl.id === "human");
    expect(human).toBeDefined();
    const draft = draftFromTemplate(human!, (key) => `t:${key}`);
    expect(draft).toMatchObject({
      name: "t:agents.evals.templates.human.name",
      persona: "t:agents.evals.templates.human.persona",
      goal: "t:agents.evals.templates.human.goal",
      dialect: "saudi",
      expectedOutcome: "handed_off",
    });
    expect(draft.openingMessage).not.toBe("");
    expect(validateScenarioDraft(draft)).toEqual({});
  });
});

describe("eval API calls", () => {
  it("reads the runs with the publish gate state", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            runs: [run],
            latestVersion: { id: "ver_2", versionNumber: 2 },
            blockPublishOnFailedEval: true,
            latestVersionPassed: true,
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchEvalRuns("org_1", "agt_1")).resolves.toMatchObject({
      runs: [{ id: "run_1", status: "passed", versionNumber: 2 }],
      blockPublishOnFailedEval: true,
      latestVersionPassed: true,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://localhost/api/organizations/org_1/agents/agt_1/evals/runs",
    );
  });

  it("starts a run and sets the owner gate", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ run: { ...run, status: "running" } }), {
          status: 202,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ blockPublishOnFailedEval: false }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(startEvalRun("org_1", "agt_1")).resolves.toMatchObject({
      status: "running",
    });
    await expect(setPublishGate("org_1", "agt_1", false)).resolves.toBe(false);
    expect(fetchMock.mock.calls[1]).toEqual([
      "http://localhost/api/organizations/org_1/agents/agt_1/evals/settings",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ blockPublishOnFailedEval: false }),
      }),
    ]);
  });

  it("throws the API error with its code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({ code: "eval.no_scenarios", message: "Add one" }),
            { status: 422 },
          ),
      ),
    );
    await expect(startEvalRun("org_1", "agt_1")).rejects.toEqual(
      new ApiError(422, "eval.no_scenarios", "Add one"),
    );
  });

  it("polls only while a run is in progress", () => {
    expect(isRunActive({ status: "running" })).toBe(true);
    expect(isRunActive({ status: "failed" })).toBe(false);
    expect(isRunActive(undefined)).toBe(false);
  });
});
