import { describe, expect, it, vi } from "vitest";

import {
  AGREEMENT_MISSING,
  createEverything,
  newSetupProgress,
} from "./create-everything";

import type {
  NewAgent,
  SetupAnswers,
  SetupPhase,
  SetupRequests,
} from "./create-everything";
import type { Workspace } from "./create-workspace";
import type { Mock } from "vitest";

const agent: NewAgent = {
  name: "Customer support",
  language: "en",
  template: "store",
  tone: "friendly",
};

const answers: SetupAnswers = {
  businessName: "Rose Corner",
  agreement: "ticked",
  agent,
  site: "https://rosecorner.sa/",
};

/** A server that remembers what was made, whatever the answers said. */
function fakeServer() {
  const workspaces: Workspace[] = [];
  const agents: { id: string; name: string }[] = [];
  let slugs = 0;
  const requests = {
    acceptAgreement: vi.fn<SetupRequests["acceptAgreement"]>(() =>
      Promise.resolve(),
    ),
    listWorkspaces: vi.fn<SetupRequests["listWorkspaces"]>(() =>
      Promise.resolve([...workspaces]),
    ),
    getSlug: vi.fn<SetupRequests["getSlug"]>((name: string) => {
      slugs += 1;
      const base = name.toLowerCase().replaceAll(" ", "-");
      return Promise.resolve(slugs === 1 ? base : `${base}-${slugs}`);
    }),
    createWorkspace: vi.fn<SetupRequests["createWorkspace"]>(
      ({ name, slug }: { name: string; slug: string }) => {
        const made = { id: `w${workspaces.length + 1}`, name, slug };
        workspaces.push(made);
        return Promise.resolve(made);
      },
    ),
    renameWorkspace: vi.fn<SetupRequests["renameWorkspace"]>(
      (id: string, name: string) => {
        const index = workspaces.findIndex((item) => item.id === id);
        workspaces[index] = { ...workspaces[index]!, name };
        return Promise.resolve();
      },
    ),
    listAgents: vi.fn<SetupRequests["listAgents"]>(() =>
      Promise.resolve([...agents]),
    ),
    createAgent: vi.fn<SetupRequests["createAgent"]>(
      (_: string, { name }: NewAgent) => {
        const made = { id: `a${agents.length + 1}`, name };
        agents.push(made);
        return Promise.resolve(made);
      },
    ),
    updateAgent: vi.fn<SetupRequests["updateAgent"]>(() => Promise.resolve()),
    readSite: vi.fn<SetupRequests["readSite"]>(() => Promise.resolve()),
  } satisfies SetupRequests;
  return { requests, workspaces, agents };
}

const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const noPhase = () => undefined;

/** The request arrives and is carried out, but its answer is lost. */
function loseAnswerOnce<Args extends unknown[], Result>(
  mock: Mock<(...args: Args) => Promise<Result>>,
) {
  const original = mock.getMockImplementation()!;
  mock.mockImplementationOnce(async (...args) => {
    await original(...args);
    throw new TypeError("Failed to fetch");
  });
}

describe("createEverything", () => {
  it("makes everything in order and says what it is doing", async () => {
    const { requests } = fakeServer();
    const phases: SetupPhase[] = [];
    const result = await createEverything(
      requests,
      newSetupProgress(),
      answers,
      (phase) => phases.push(phase),
    );
    expect(result).toEqual({
      workspace: { id: "w1", name: "Rose Corner", slug: "rose-corner" },
      agentId: "a1",
    });
    expect(phases).toEqual(["workspace", "agent"]);
    const order = [
      requests.acceptAgreement,
      requests.createWorkspace,
      requests.createAgent,
      requests.readSite,
    ].map((mock) => mock.mock.invocationCallOrder[0]!);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(requests.readSite).toHaveBeenCalledWith(
      "w1",
      "a1",
      "https://rosecorner.sa/",
    );
  });

  it("asks the server for nothing before the agreement is accepted", async () => {
    const { requests } = fakeServer();
    await expect(
      createEverything(
        requests,
        newSetupProgress(),
        { ...answers, agreement: "missing" },
        noPhase,
      ),
    ).rejects.toThrow(AGREEMENT_MISSING);
    for (const request of Object.values(requests)) {
      expect(request).not.toHaveBeenCalled();
    }
  });

  it("makes no workspace when the agreement could not be saved", async () => {
    const { requests } = fakeServer();
    requests.acceptAgreement.mockImplementationOnce(offline);
    const progress = newSetupProgress();
    await expect(
      createEverything(requests, progress, answers, noPhase),
    ).rejects.toThrow("Failed to fetch");
    expect(requests.createWorkspace).not.toHaveBeenCalled();
    await createEverything(requests, progress, answers, noPhase);
    expect(requests.createWorkspace).toHaveBeenCalledTimes(1);
  });

  it("does not ask again for an agreement accepted earlier", async () => {
    const { requests } = fakeServer();
    await createEverything(
      requests,
      newSetupProgress(),
      { ...answers, agreement: "accepted" },
      noPhase,
    );
    expect(requests.acceptAgreement).not.toHaveBeenCalled();
  });

  describe("trying again", () => {
    it("never makes a second workspace when the agent was refused", async () => {
      const { requests, workspaces, agents } = fakeServer();
      requests.createAgent.mockImplementationOnce(offline);
      const progress = newSetupProgress();
      await expect(
        createEverything(requests, progress, answers, noPhase),
      ).rejects.toThrow("Failed to fetch");
      expect(progress.workspace?.slug).toBe("rose-corner");
      await createEverything(requests, progress, answers, noPhase);
      expect(workspaces).toHaveLength(1);
      expect(agents).toHaveLength(1);
      expect(requests.acceptAgreement).toHaveBeenCalledTimes(1);
    });

    it("finds the workspace whose answer was lost, at once", async () => {
      const { requests, workspaces, agents } = fakeServer();
      loseAnswerOnce(requests.createWorkspace);
      const result = await createEverything(
        requests,
        newSetupProgress(),
        answers,
        noPhase,
      );
      expect(result.workspace.id).toBe("w1");
      expect(workspaces).toHaveLength(1);
      expect(agents).toHaveLength(1);
    });

    it("finds it on the next try when the list failed too", async () => {
      const { requests, workspaces } = fakeServer();
      loseAnswerOnce(requests.createWorkspace);
      requests.listWorkspaces.mockImplementationOnce(offline);
      const progress = newSetupProgress();
      await expect(
        createEverything(requests, progress, answers, noPhase),
      ).rejects.toThrow("Failed to fetch");
      await createEverything(requests, progress, answers, noPhase);
      expect(workspaces).toHaveLength(1);
    });

    it("keeps one workspace when its name was changed in between", async () => {
      const { requests, workspaces } = fakeServer();
      loseAnswerOnce(requests.createWorkspace);
      requests.listWorkspaces.mockImplementationOnce(offline);
      const progress = newSetupProgress();
      await expect(
        createEverything(requests, progress, answers, noPhase),
      ).rejects.toThrow("Failed to fetch");
      await createEverything(
        requests,
        progress,
        { ...answers, businessName: "Rose House" },
        noPhase,
      );
      expect(workspaces).toEqual([
        { id: "w1", name: "Rose House", slug: "rose-corner" },
      ]);
    });

    it("asks for the same address again, so a late one cannot double", async () => {
      const { requests } = fakeServer();
      requests.createWorkspace.mockImplementationOnce(offline);
      const progress = newSetupProgress();
      await expect(
        createEverything(requests, progress, answers, noPhase),
      ).rejects.toThrow("Failed to fetch");
      await createEverything(requests, progress, answers, noPhase);
      expect(requests.getSlug).toHaveBeenCalledTimes(1);
      expect(
        requests.createWorkspace.mock.calls.map(([input]) => input.slug),
      ).toEqual(["rose-corner", "rose-corner"]);
    });

    it("asks for a new address when somebody else took this one", async () => {
      const { requests, workspaces } = fakeServer();
      requests.createWorkspace.mockImplementationOnce(() =>
        Promise.reject(
          Object.assign(new Error("Organization already exists"), {
            error: { code: "ORGANIZATION_ALREADY_EXISTS" },
          }),
        ),
      );
      const progress = newSetupProgress();
      await expect(
        createEverything(requests, progress, answers, noPhase),
      ).rejects.toThrow("Organization already exists");
      await createEverything(requests, progress, answers, noPhase);
      expect(workspaces.map(({ slug }) => slug)).toEqual(["rose-corner-2"]);
    });

    it("finds the agent whose answer was lost, at once", async () => {
      const { requests, agents } = fakeServer();
      loseAnswerOnce(requests.createAgent);
      const { agentId } = await createEverything(
        requests,
        newSetupProgress(),
        answers,
        noPhase,
      );
      expect(agentId).toBe("a1");
      expect(agents).toHaveLength(1);
      expect(requests.updateAgent).not.toHaveBeenCalled();
    });

    it("keeps one agent when its name was changed in between", async () => {
      const { requests, agents } = fakeServer();
      loseAnswerOnce(requests.createAgent);
      requests.listAgents.mockImplementationOnce(offline);
      const progress = newSetupProgress();
      await expect(
        createEverything(requests, progress, answers, noPhase),
      ).rejects.toThrow("Failed to fetch");
      const { agentId } = await createEverything(
        requests,
        progress,
        { ...answers, agent: { ...agent, name: "Rose" } },
        noPhase,
      );
      expect(agentId).toBe("a1");
      expect(agents).toHaveLength(1);
      expect(requests.updateAgent).toHaveBeenCalledWith("w1", "a1", {
        name: "Rose",
        language: "en",
      });
    });
  });

  it("goes on when the website cannot be read", async () => {
    const { requests } = fakeServer();
    requests.readSite.mockImplementationOnce(offline);
    await expect(
      createEverything(requests, newSetupProgress(), answers, noPhase),
    ).resolves.toMatchObject({ agentId: "a1" });
  });

  it("reads nothing when there is no website", async () => {
    const { requests } = fakeServer();
    await createEverything(
      requests,
      newSetupProgress(),
      { ...answers, site: null },
      noPhase,
    );
    expect(requests.readSite).not.toHaveBeenCalled();
  });

  describe("in a workspace that exists", () => {
    const existing = { id: "w9", name: "Oud House", slug: "oud-house" };
    const more = { ...answers, businessName: null } satisfies SetupAnswers;

    it("makes only the agent", async () => {
      const { requests } = fakeServer();
      const result = await createEverything(
        requests,
        newSetupProgress(existing),
        more,
        noPhase,
      );
      expect(result.workspace).toBe(existing);
      expect(requests.acceptAgreement).not.toHaveBeenCalled();
      expect(requests.createWorkspace).not.toHaveBeenCalled();
    });

    it("does not take an older agent of the same name for the new one", async () => {
      const { requests, agents } = fakeServer();
      agents.push({ id: "old", name: agent.name });
      requests.createAgent.mockImplementationOnce(offline);
      const progress = newSetupProgress(existing);
      await expect(
        createEverything(requests, progress, more, noPhase),
      ).rejects.toThrow("Failed to fetch");
      const { agentId } = await createEverything(
        requests,
        progress,
        more,
        noPhase,
      );
      expect(agentId).toBe("a2");
      expect(agents.map(({ id }) => id)).toEqual(["old", "a2"]);
    });
  });
});
