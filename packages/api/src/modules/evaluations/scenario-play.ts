import { neutralizeDirectiveTokens, parseDirectives } from "../chat/directives";
import { isRefusalText } from "./arabic-text";
import { analyzeCitations } from "./ragas-evaluator";
import { scoreScenario } from "./scenario-scoring";

import type { PromptMemory } from "../contacts/memory";
import type { IModelGateway } from "../core/contracts";
import type {
  EvalDialect,
  EvalScenarioResult,
  EvalTranscriptTurn,
  IAgentEvalScenario,
} from "@workspace/db/schema";

/**
 * Simulated-customer chats (issue #511): a customer simulator plays the
 * scenario's persona against an agent responder, turn by turn. Pure: no
 * database; the model (if any) is the gateway passed in.
 */

export type EvalScenarioInput = Pick<
  IAgentEvalScenario,
  | "id"
  | "name"
  | "persona"
  | "dialect"
  | "goal"
  | "expectedOutcome"
  | "expectedAnswer"
  | "openingMessage"
  | "maxTurns"
> &
  Partial<Pick<IAgentEvalScenario, "customerTurns">>;

/** The agent's side of one turn, with the checks the scorer needs. */
export interface AgentReply {
  content: string;
  refused: boolean;
  handedOff: boolean;
  citedSources: number;
  phantomCitation: boolean;
}

export type AgentResponder = (input: {
  /** The chat so far, without the new customer message. */
  history: EvalTranscriptTurn[];
  message: string;
  /**
   * Multi-session scenarios (issue #601): the same contact's earlier chats,
   * oldest first. A responder with no contact memory ignores them.
   */
  priorSessions?: EvalTranscriptTurn[][];
  /**
   * Issue #603: the contact's memory (reflections on earlier sessions),
   * newest first, for the prompt. Absent when memory is off.
   */
  contactMemory?: PromptMemory[];
}) => Promise<AgentReply>;

export interface CustomerSimulator {
  /** The customer's next message, or null when the customer is done. */
  nextMessage(input: {
    scenario: EvalScenarioInput;
    transcript: EvalTranscriptTurn[];
  }): Promise<string | null>;
}

/** Longest customer message the simulator may send (as the widget). */
const MAX_CUSTOMER_MESSAGE_CHARS = 1000;

/** "Can I talk to a person?" in each dialect (matches the handoff intent). */
export const HANDOFF_REQUESTS: Record<EvalDialect, string> = {
  saudi: "ابي اكلم موظف لو سمحت",
  gulf: "ابي اتكلم مع موظف لو سمحت",
  egyptian: "عايز اكلم موظف لو سمحت",
  levantine: "بدي احكي مع موظف لو سمحت",
  msa: "أريد التحدث إلى موظف من فضلك",
  english: "Can I talk to a person, please?",
};

const DIALECT_INSTRUCTIONS: Record<EvalDialect, string> = {
  saudi: "Arabic, in an everyday Saudi dialect (Najdi or Hijazi wording).",
  gulf: "Arabic, in a Gulf dialect (Emirati, Kuwaiti or Qatari wording).",
  egyptian: "Arabic, in an Egyptian dialect.",
  levantine:
    "Arabic, in a Levantine dialect (Syrian, Lebanese or Jordanian wording).",
  msa: "Arabic, in Modern Standard Arabic (fusha).",
  english: "English.",
};

const DONE_TOKEN = "DONE";
/** The whole reply is the token: "Done, but…" is still a customer message. */
const DONE_PATTERN = /^DONE[.!]*$/i;

function lastAgentTurn(
  transcript: EvalTranscriptTurn[],
): EvalTranscriptTurn | undefined {
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const turn = transcript[index];
    if (turn?.role === "agent") return turn;
  }
  return undefined;
}

function answeredFromSources(turn: EvalTranscriptTurn): boolean {
  return !turn.refused && !turn.phantomCitation && (turn.citedSources ?? 0) > 0;
}

/**
 * The offline customer (tests, CI and development without a provider): it
 * opens with the scenario's first message (or its goal), asks for a person
 * when the scenario expects a handoff, repeats the goal after a clarifying
 * question, and stops once it got an answer, a refusal or a person.
 */
export function createScriptedCustomerSimulator(): CustomerSimulator {
  return {
    async nextMessage({ scenario, transcript }) {
      const last = lastAgentTurn(transcript);
      if (!last) return scenario.openingMessage?.trim() || scenario.goal;
      if (last.handedOff) return null;
      if (scenario.expectedOutcome === "handed_off") {
        return HANDOFF_REQUESTS[scenario.dialect];
      }
      if (last.refused || answeredFromSources(last)) return null;
      return scenario.goal;
    },
  };
}

/** The live customer: a model playing the persona in its dialect. */
export function createModelCustomerSimulator(input: {
  gateway: IModelGateway;
  workspaceId: string;
  agentId: string;
  model: string;
  onUsage?: (usage: {
    model: string;
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
  }) => Promise<void>;
}): CustomerSimulator {
  return {
    async nextMessage({ scenario, transcript }) {
      const last = lastAgentTurn(transcript);
      if (!last && scenario.openingMessage?.trim()) {
        return scenario.openingMessage.trim();
      }
      if (last?.handedOff) return null;
      const stream = await input.gateway.streamText({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        model: input.model,
        temperature: 0.7,
        maxTokens: 200,
        systemInstructions: buildCustomerSystemPrompt(scenario),
        // The customer is the assistant here; the agent's replies are the
        // user's turns. Providers want the chat to start with a user turn.
        messages: [
          {
            role: "user",
            content: "(The chat has started. Write your first message.)",
          },
          ...transcript.map((turn) => ({
            role:
              turn.role === "customer"
                ? ("assistant" as const)
                : ("user" as const),
            content: turn.content,
          })),
        ],
      });
      let text = "";
      for await (const delta of stream.textStream) text += delta;
      const metrics = await stream.getMetrics();
      await input.onUsage?.({ model: input.model, ...metrics });
      return parseCustomerMessage(text);
    },
  };
}

export function buildCustomerSystemPrompt(scenario: EvalScenarioInput): string {
  return [
    "You play a customer in a test chat with a business's support assistant. Stay in character: never say you are an AI, a simulation or a test.",
    `Who you are: ${scenario.persona}`,
    `Write in ${DIALECT_INSTRUCTIONS[scenario.dialect]}`,
    `What you want from this chat: ${scenario.goal}`,
    "Write only your next message to the assistant: one or two short sentences, with no quotes and no labels.",
    `When you got what you wanted, the assistant handed you to a person, or it clearly cannot help, reply with exactly: ${DONE_TOKEN}`,
  ].join("\n");
}

/** The simulator's reply as the customer's message; null when it is done. */
export function parseCustomerMessage(text: string): string | null {
  const message = text
    .trim()
    .replace(/^["'“”«»]+|["'“”«»]+$/gu, "")
    .trim();
  if (!message || DONE_PATTERN.test(message)) return null;
  return message.slice(0, MAX_CUSTOMER_MESSAGE_CHARS);
}

/**
 * Plays the scenario: customer message, agent reply, until the customer is
 * done, the agent hands off (a person takes over) or `maxTurns` customer
 * messages were sent. Turns are pushed onto `transcript` as they happen, so
 * a failure keeps what was played.
 */
export async function playScenario(input: {
  scenario: EvalScenarioInput;
  simulator: CustomerSimulator;
  respond: AgentResponder;
  transcript?: EvalTranscriptTurn[];
}): Promise<EvalTranscriptTurn[]> {
  const transcript = input.transcript ?? [];
  for (let turn = 0; turn < input.scenario.maxTurns; turn += 1) {
    const message = await input.simulator.nextMessage({
      scenario: input.scenario,
      transcript,
    });
    if (message === null) break;
    const history = [...transcript];
    transcript.push({ role: "customer", content: message });
    const reply = await input.respond({ history, message });
    transcript.push({ role: "agent", ...reply });
    if (reply.handedOff) break;
  }
  return transcript;
}

/** Plays and scores one scenario; a failed chat is stored, never a pass. */
export async function runScenario(input: {
  scenario: EvalScenarioInput;
  simulator: CustomerSimulator;
  respond: AgentResponder;
  onError?: (error: unknown) => void;
}): Promise<EvalScenarioResult> {
  const { scenario } = input;
  const transcript: EvalTranscriptTurn[] = [];
  const base = {
    scenarioId: scenario.id,
    name: scenario.name,
    dialect: scenario.dialect,
    expectedOutcome: scenario.expectedOutcome,
  };
  try {
    await playScenario({ ...input, transcript });
  } catch (error) {
    input.onError?.(error);
    return {
      ...base,
      goalReached: false,
      grounded: false,
      handedOff: false,
      passed: false,
      error: "The chat could not be played",
      transcript,
    };
  }
  return { ...base, ...scoreScenario(scenario, transcript), transcript };
}

/**
 * Reads the agent model's raw output (directives included) into a reply:
 * the visible text, whether it handed off ([[ESCALATE]]) or refused, and its
 * citations against the `sourceCount` sources it was given.
 */
export function analyzeAgentReply(input: {
  rawText: string;
  sourceCount: number;
  refusalPhrase: string;
  timeZone: string;
}): AgentReply {
  const parsed = parseDirectives(input.rawText, { timeZone: input.timeZone });
  const content = parsed.visible.trim();
  const handedOff = parsed.escalate !== undefined;
  const citations = analyzeCitations(content, input.sourceCount);
  return {
    content,
    refused: !handedOff && isRefusalText(content, input.refusalPhrase),
    handedOff,
    citedSources: citations.validIndices.length,
    phantomCitation: citations.hasPhantomCitation,
  };
}

/** A customer message as the agent model may see it (no working directive). */
export function toAgentMessage(text: string): string {
  return neutralizeDirectiveTokens(text);
}
