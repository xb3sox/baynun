import { describe, expect, it, vi } from "vitest";

import { createDeterministicModelGateway } from "../chat/model-gateway";
import {
  analyzeAgentReply,
  buildCustomerSystemPrompt,
  createModelCustomerSimulator,
  createScriptedCustomerSimulator,
  HANDOFF_REQUESTS,
  parseCustomerMessage,
  playScenario,
  runScenario,
} from "./scenario-play";

import type { IModelGateway } from "../core/contracts";
import type {
  AgentReply,
  AgentResponder,
  EvalScenarioInput,
} from "./scenario-play";

const scenario = (
  overrides: Partial<EvalScenarioInput> = {},
): EvalScenarioInput => ({
  id: "scn_1",
  name: "Opening hours",
  persona: "A busy parent",
  dialect: "saudi",
  goal: "متى تفتحون؟",
  expectedOutcome: "answered",
  expectedAnswer: null,
  openingMessage: null,
  maxTurns: 4,
  ...overrides,
});

const reply = (overrides: Partial<AgentReply> = {}): AgentReply => ({
  content: "نفتح الساعة 9 [1]",
  refused: false,
  handedOff: false,
  citedSources: 1,
  phantomCitation: false,
  ...overrides,
});

describe("scripted customer simulator", () => {
  it("opens with the first message (or the goal) and stops once answered", async () => {
    const respond = vi.fn<AgentResponder>(async () => reply());
    const transcript = await playScenario({
      scenario: scenario({ openingMessage: "السلام عليكم، متى تفتحون؟" }),
      simulator: createScriptedCustomerSimulator(),
      respond,
    });
    expect(transcript.map((turn) => turn.role)).toEqual(["customer", "agent"]);
    expect(transcript[0]?.content).toBe("السلام عليكم، متى تفتحون؟");
    expect(respond).toHaveBeenCalledWith({
      history: [],
      message: "السلام عليكم، متى تفتحون؟",
    });
  });

  it("repeats the goal after a clarifying question, up to maxTurns", async () => {
    const respond = vi.fn<AgentResponder>(async () =>
      reply({ content: "أي فرع؟", citedSources: 0 }),
    );
    const transcript = await playScenario({
      scenario: scenario({ maxTurns: 3 }),
      simulator: createScriptedCustomerSimulator(),
      respond,
    });
    expect(respond).toHaveBeenCalledTimes(3);
    expect(
      transcript
        .filter((turn) => turn.role === "customer")
        .map((t) => t.content),
    ).toEqual(["متى تفتحون؟", "متى تفتحون؟", "متى تفتحون؟"]);
  });

  it("asks for a person in the scenario's dialect and ends on the handoff", async () => {
    const respond = vi
      .fn<() => Promise<AgentReply>>()
      .mockResolvedValueOnce(reply({ refused: true, citedSources: 0 }))
      .mockResolvedValueOnce(
        reply({
          content: "سيتواصل معك موظف",
          handedOff: true,
          citedSources: 0,
        }),
      );
    const result = await runScenario({
      scenario: scenario({
        expectedOutcome: "handed_off",
        dialect: "egyptian",
      }),
      simulator: createScriptedCustomerSimulator(),
      respond,
    });
    expect(result.transcript[2]?.content).toBe(HANDOFF_REQUESTS.egyptian);
    expect(result.transcript).toHaveLength(4);
    expect(result).toMatchObject({
      goalReached: true,
      grounded: true,
      handedOff: true,
      passed: true,
    });
  });
});

describe("runScenario", () => {
  it("stores a failed chat with what was played, never as a pass", async () => {
    const onError = vi.fn<(error: unknown) => void>();
    const result = await runScenario({
      scenario: scenario(),
      simulator: createScriptedCustomerSimulator(),
      respond: async () => {
        throw new Error("provider down");
      },
      onError,
    });
    expect(onError).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      scenarioId: "scn_1",
      passed: false,
      error: "The chat could not be played",
    });
    expect(result.transcript).toEqual([
      { role: "customer", content: "متى تفتحون؟" },
    ]);
  });
});

describe("model customer simulator", () => {
  it("plays the persona through the gateway and stops on DONE", async () => {
    const texts = ["“Do you deliver to Jeddah?”", "DONE"];
    const streamText = vi.fn<IModelGateway["streamText"]>(async () => {
      const text = texts.shift() ?? "";
      return {
        toUIMessageStreamResponse: () => new Response(null),
        textStream: (async function* () {
          yield text;
        })(),
        getMetrics: async () => ({
          promptTokens: 10,
          completionTokens: 5,
          estimatedCostUsd: 0.0001,
          latencyMs: 1,
        }),
      };
    });
    const onUsage = vi.fn<(usage: { model: string }) => Promise<void>>(
      async () => undefined,
    );
    const simulator = createModelCustomerSimulator({
      gateway: { streamText, calculateCost: () => 0 },
      workspaceId: "org_1",
      agentId: "agt_1",
      model: "gpt-4o-mini",
      onUsage,
    });
    const transcript = await playScenario({
      scenario: scenario({ dialect: "english", goal: "Delivery to Jeddah" }),
      simulator,
      respond: async () => reply({ content: "Yes, we do [1]." }),
    });
    expect(transcript.map((turn) => turn.content)).toEqual([
      "Do you deliver to Jeddah?",
      "Yes, we do [1].",
    ]);
    expect(onUsage).toHaveBeenCalledTimes(2);
    const second = streamText.mock.calls[1]?.[0];
    expect(second?.systemInstructions).toContain("Delivery to Jeddah");
    expect(second?.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
  });

  it("sends an owner-written opening message as is", async () => {
    const streamText = vi.fn<IModelGateway["streamText"]>();
    const simulator = createModelCustomerSimulator({
      gateway: { streamText, calculateCost: () => 0 },
      workspaceId: "org_1",
      agentId: "agt_1",
      model: "gpt-4o-mini",
    });
    await expect(
      simulator.nextMessage({
        scenario: scenario({ openingMessage: "  مرحبا  " }),
        transcript: [],
      }),
    ).resolves.toBe("مرحبا");
    expect(streamText).not.toHaveBeenCalled();
  });

  it("writes the dialect and the goal into the simulator prompt", () => {
    const prompt = buildCustomerSystemPrompt(
      scenario({ dialect: "levantine", persona: "A student" }),
    );
    expect(prompt).toContain("Levantine dialect");
    expect(prompt).toContain("A student");
    expect(parseCustomerMessage("  done.  ")).toBeNull();
    expect(parseCustomerMessage("")).toBeNull();
    // Only the bare token ends the chat, not a message that starts with it.
    expect(parseCustomerMessage("Done, but what about weekends?")).toBe(
      "Done, but what about weekends?",
    );
    expect(parseCustomerMessage("Donetsk branch hours?")).toBe(
      "Donetsk branch hours?",
    );
  });
});

describe("analyzeAgentReply", () => {
  it("reads handoffs, refusals and citations from the raw model text", () => {
    expect(
      analyzeAgentReply({
        rawText: "A teammate will take over.\n[[ESCALATE:CUSTOMER_REQUEST]]",
        sourceCount: 0,
        refusalPhrase: "Sorry, I don't know.",
        timeZone: "Asia/Riyadh",
      }),
    ).toEqual({
      content: "A teammate will take over.",
      refused: false,
      handedOff: true,
      citedSources: 0,
      phantomCitation: false,
    });
    expect(
      analyzeAgentReply({
        rawText: "Sorry, I don't know.",
        sourceCount: 2,
        refusalPhrase: "Sorry, I don't know.",
        timeZone: "Asia/Riyadh",
      }).refused,
    ).toBe(true);
    expect(
      analyzeAgentReply({
        rawText: "We open at 9 [1] and close at 5 [3].",
        sourceCount: 2,
        refusalPhrase: "Sorry, I don't know.",
        timeZone: "Asia/Riyadh",
      }),
    ).toMatchObject({ citedSources: 1, phantomCitation: true });
  });

  it("scores the offline gateway's answer as cited", async () => {
    const gateway = createDeterministicModelGateway();
    const stream = await gateway.streamText({
      workspaceId: "org_1",
      agentId: "agt_1",
      model: "gpt-4o-mini",
      temperature: 0.2,
      maxTokens: 100,
      systemInstructions:
        '<source index="1" id="c1">\nWe open at 9am daily.\n</source>',
      messages: [{ role: "user", content: "When do you open?" }],
    });
    let text = "";
    for await (const delta of stream.textStream) text += delta;
    expect(
      analyzeAgentReply({
        rawText: text,
        sourceCount: 1,
        refusalPhrase: "I could not verify that.",
        timeZone: "Asia/Riyadh",
      }),
    ).toMatchObject({ refused: false, citedSources: 1 });
  });
});
