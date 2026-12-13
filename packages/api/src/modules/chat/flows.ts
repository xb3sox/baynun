import { CHAT_ACTION_MAX_CALLS } from "./action-tools";

import type {
  AgentFlow,
  AgentFlowAnswerKind,
  AgentFlowButton,
  AgentFlowNode,
  ConversationFlowState,
} from "@workspace/db/schema";

/**
 * Flows (issue #494): guided conversations built on the canvas. This is the
 * step runner for the scripted side of an agent, next to the procedures
 * runner (`procedures.ts`): it shares the conversation state store
 * (`conversation.metadata`), the agent version that carries the definitions
 * and the action path (`runFlowAction` in `action-tools.ts`, the approval
 * gate and the SSRF-guarded egress), but walks the graph itself instead of
 * asking the model. Pure: no db; the action runs through `runAction`.
 */

/** Nodes one turn may visit: a graph that never waits stops here. */
export const FLOW_MAX_STEPS_PER_TURN = 50;
/** Actions one turn may run, like a chat turn's tool calls. */
export const FLOW_MAX_ACTIONS_PER_TURN = CHAT_ACTION_MAX_CALLS;
/** Invalid answers to one question before the AI takes over. */
export const FLOW_MAX_RETRIES = 2;
/** Longest saved answer or action field. */
export const FLOW_VARIABLE_MAX_LENGTH = 500;
/** Action response fields saved per HTTP node. */
const FLOW_SAVED_FIELDS_MAX = 20;

export type FlowOutcome =
  /** No flow ran: the AI answers as usual. */
  | "none"
  /** The flow replied and waits for the next answer. */
  | "waiting"
  /** The flow replied and ended. */
  | "completed"
  /** The flow replied (or not) and a person takes over. */
  | "handoff"
  /** The flow gave control back: the AI answers this message. */
  | "ai";

export interface FlowActionCall {
  toolId: string;
  /** The run's variables; the caller maps them to the action's inputs. */
  variables: Record<string, string>;
}

export interface FlowActionResult {
  /** Ran (or was queued for approval): the `success` exit. */
  ok: boolean;
  /** The response body, for `saveAs`. */
  body?: unknown;
}

export interface FlowTurnResult {
  outcome: FlowOutcome;
  /** The flow that ran this turn, if any. */
  flowId: string | null;
  /** What the flow says this turn, in order (sent as one reply). */
  texts: string[];
  /** The waiting node's quick replies (empty unless at a `buttons` node). */
  buttons: AgentFlowButton[];
  /** Variables the visitor's answer filled this turn. */
  saved: string[];
  /** What the conversation remembers; `changed: false` stores nothing. */
  state: ConversationFlowState | null;
  changed: boolean;
}

/**
 * One visitor message against the agent's flows: continues the flow that
 * waits for an answer, else starts the one the message triggers.
 */
export async function runFlowTurn(input: {
  flows: readonly AgentFlow[];
  stored: ConversationFlowState | null | undefined;
  text: string;
  /** No earlier visitor message in this conversation. */
  isConversationStart: boolean;
  runAction: (call: FlowActionCall) => Promise<FlowActionResult>;
  now?: () => Date;
}): Promise<FlowTurnResult> {
  const now = input.now ?? (() => new Date());
  const stored = input.stored ?? null;
  const texts: string[] = [];
  const saved: string[] = [];
  const none = (changed: boolean): FlowTurnResult => ({
    outcome: "none",
    flowId: null,
    texts,
    buttons: [],
    saved,
    state: changed ? null : stored,
    changed,
  });

  let flow: AgentFlow | null = null;
  let variables: Record<string, string> = {};
  let nextId: string | null = null;

  const waiting = stored?.status === "waiting" ? stored : null;
  const activeFlow = waiting
    ? input.flows.find((f) => f.id === waiting.flowId && f.enabled)
    : undefined;
  const waitingNode = activeFlow?.nodes.find((n) => n.id === waiting?.nodeId);

  const finish = (
    outcome: Exclude<FlowOutcome, "none">,
    current: AgentFlow,
    nodeId: string,
    extra: { buttons?: AgentFlowButton[]; retries?: number } = {},
  ): FlowTurnResult => ({
    outcome,
    flowId: current.id,
    texts,
    buttons: extra.buttons ?? [],
    saved,
    state: {
      flowId: current.id,
      name: current.name,
      nodeId,
      status: STATUS_OF[outcome],
      variables,
      ...(outcome === "waiting" ? { retries: extra.retries ?? 0 } : {}),
      updatedAt: now().toISOString(),
    },
    changed: true,
  });

  if (waiting && activeFlow && waitingNode) {
    flow = activeFlow;
    variables = { ...waiting.variables };
    if (waitingNode.type === "buttons") {
      const choice = matchButton(waitingNode.data.buttons, input.text);
      // Free text the menu cannot answer goes to the AI.
      if (!choice) return finish("ai", flow, waitingNode.id);
      nextId = exitOf(flow, waitingNode.id, choice.id);
    } else if (waitingNode.type === "question") {
      const answer = parseFlowAnswer(waitingNode.data.validation, input.text);
      if (!answer.ok) {
        const retries = (waiting.retries ?? 0) + 1;
        if (retries > FLOW_MAX_RETRIES) {
          return finish("ai", flow, waitingNode.id);
        }
        texts.push(
          interpolateFlowText(
            waitingNode.data.retryText ?? waitingNode.data.text,
            variables,
          ),
        );
        return finish("waiting", flow, waitingNode.id, { retries });
      }
      variables[waitingNode.data.variable] = answer.value;
      saved.push(waitingNode.data.variable);
      nextId = exitOf(flow, waitingNode.id);
    } else {
      // Only buttons and questions wait; anything else is a stale state.
      flow = null;
    }
  }

  if (!flow) {
    const triggered = findTriggeredFlow(
      input.flows,
      input.text,
      input.isConversationStart,
    );
    // A waiting state whose flow or node is gone is dropped.
    if (!triggered) return none(waiting !== null);
    flow = triggered;
    variables = {};
    const start = flow.nodes.find((n) => n.type === "start");
    nextId = start ? exitOf(flow, start.id) : null;
  }

  const nodes = new Map(flow.nodes.map((n) => [n.id, n]));
  let lastId = flow.nodes.find((n) => n.type === "start")?.id ?? "";
  let actions = 0;
  for (let step = 0; step < FLOW_MAX_STEPS_PER_TURN; step += 1) {
    const node: AgentFlowNode | undefined = nextId
      ? nodes.get(nextId)
      : undefined;
    // A loose end finishes the flow.
    if (!node) return finish("completed", flow, lastId);
    lastId = node.id;
    switch (node.type) {
      case "start":
        nextId = exitOf(flow, node.id);
        break;
      case "message":
        texts.push(interpolateFlowText(node.data.text, variables));
        nextId = exitOf(flow, node.id);
        break;
      case "buttons":
        texts.push(interpolateFlowText(node.data.text, variables));
        return finish("waiting", flow, node.id, {
          buttons: node.data.buttons,
        });
      case "question":
        texts.push(interpolateFlowText(node.data.text, variables));
        return finish("waiting", flow, node.id);
      case "condition":
        nextId = exitOf(
          flow,
          node.id,
          evaluateCondition(node.data, variables) ? "true" : "false",
        );
        break;
      case "http": {
        let result: FlowActionResult = { ok: false };
        if (node.data.toolId && actions < FLOW_MAX_ACTIONS_PER_TURN) {
          actions += 1;
          result = await input
            .runAction({
              toolId: node.data.toolId,
              variables: { ...variables },
            })
            .catch((): FlowActionResult => ({ ok: false }));
        }
        if (result.ok && node.data.saveAs) {
          Object.assign(variables, savedFields(node.data.saveAs, result.body));
        }
        nextId = exitOf(flow, node.id, result.ok ? "success" : "failure");
        break;
      }
      case "handoff":
        if (node.data.text) {
          texts.push(interpolateFlowText(node.data.text, variables));
        }
        return finish("handoff", flow, node.id);
      case "ai":
        return finish("ai", flow, node.id);
      case "end":
        if (node.data.text) {
          texts.push(interpolateFlowText(node.data.text, variables));
        }
        return finish("completed", flow, node.id);
    }
  }
  // Never waited within the step budget (a loop): nothing of the broken
  // run is sent and the AI takes over.
  texts.length = 0;
  return finish("ai", flow, lastId);
}

const STATUS_OF: Record<
  Exclude<FlowOutcome, "none">,
  ConversationFlowState["status"]
> = {
  waiting: "waiting",
  completed: "completed",
  handoff: "handed_off",
  ai: "handed_back",
};

/** The node an exit leads to, or null (a loose end). */
function exitOf(flow: AgentFlow, nodeId: string, handle = "next") {
  return (
    flow.edges.find((e) => e.source === nodeId && e.sourceHandle === handle)
      ?.target ?? null
  );
}

/**
 * The flow a message starts while none waits: a starter button's exact
 * label first, then a keyword (whole words, Arabic forms normalized), then
 * the conversation start. Disabled flows never start.
 */
export function findTriggeredFlow(
  flows: readonly AgentFlow[],
  text: string,
  isConversationStart: boolean,
): AgentFlow | null {
  const enabled = flows.filter((flow) => flow.enabled);
  const message = normalizeFlowText(text);
  if (!message) return null;
  const byButton = enabled.find(
    (flow) =>
      flow.trigger.type === "button" &&
      normalizeFlowText(flow.trigger.label) === message,
  );
  if (byButton) return byButton;
  const byKeyword = enabled.find(
    (flow) =>
      flow.trigger.type === "keyword" &&
      flow.trigger.keywords.some((keyword) =>
        containsPhrase(message, normalizeFlowText(keyword)),
      ),
  );
  if (byKeyword) return byKeyword;
  if (!isConversationStart) return null;
  return (
    enabled.find((flow) => flow.trigger.type === "conversation_start") ?? null
  );
}

/** Starter buttons of the enabled flows, for the widget and hosted page. */
export function flowStarterLabels(flows: readonly AgentFlow[]): string[] {
  return flows.flatMap((flow) =>
    flow.enabled && flow.trigger.type === "button" ? [flow.trigger.label] : [],
  );
}

/** Starter prompts the clients show: flow buttons first, no repeats. */
export const STARTER_PROMPTS_SHOWN = 6;

export function withFlowStarters(
  prompts: readonly string[],
  flows: readonly AgentFlow[],
): string[] {
  const seen = new Set<string>();
  return [...flowStarterLabels(flows), ...prompts]
    .filter((prompt) => {
      const key = normalizeFlowText(prompt);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, STARTER_PROMPTS_SHOWN);
}

const ARABIC_MARKS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;
const ARABIC_INDIC_DIGITS = /[٠-٩۰-۹]/g;

/** Latin digits for Arabic-Indic and Eastern Arabic-Indic ones. */
function latinDigits(text: string): string {
  return text.replace(ARABIC_INDIC_DIGITS, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

/**
 * Text as triggers and buttons compare it: case, spacing, Arabic marks and
 * tatweel, alef, yaa and taa marbuta forms, and digits made uniform.
 */
export function normalizeFlowText(text: string): string {
  return latinDigits(text.normalize("NFKC"))
    .replace(ARABIC_MARKS, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Arabic writes the article and one-letter particles onto the next word:
 * و/ف (and), ب/ك/ل (with, as, for), ال (the) and لل (for the).
 */
const ARABIC_PROCLITIC = /^(?:[وف]?[بكل]?(?:ال)?|[وف]?لل)$/;
const ARABIC_START = /^\p{Script=Arabic}/u;

/**
 * `phrase` appears in `text` as whole words. An Arabic phrase may also
 * follow an attached article or particle: "الحجز" and "وحجز" have "حجز".
 */
function containsPhrase(text: string, phrase: string): boolean {
  if (!phrase) return false;
  const isArabic = ARABIC_START.test(phrase);
  let from = 0;
  for (;;) {
    const index = text.indexOf(phrase, from);
    if (index < 0) return false;
    const after = text[index + phrase.length];
    if (!isWordChar(after) && startsWord(text, index, isArabic)) return true;
    from = index + 1;
  }
}

/** `index` starts a word, or follows only an Arabic proclitic. */
function startsWord(text: string, index: number, isArabic: boolean): boolean {
  let start = index;
  while (start > 0 && isWordChar(text[start - 1])) start -= 1;
  if (start === index) return true;
  return isArabic && ARABIC_PROCLITIC.test(text.slice(start, index));
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

/**
 * A choice by its label (normalized) or its 1-based number. Also maps a
 * number typed on WhatsApp to a reply's numbered choices (issue #510).
 */
export function matchButton<T extends { label: string }>(
  buttons: readonly T[],
  text: string,
): T | null {
  const message = normalizeFlowText(text);
  const byLabel = buttons.find(
    (button) => normalizeFlowText(button.label) === message,
  );
  if (byLabel) return byLabel;
  const index = /^\d{1,2}$/.test(message) ? Number(message) - 1 : -1;
  return buttons[index] ?? null;
}

/** The mark a shortened WhatsApp row title ends with. */
const CUT_MARK = "…";

/**
 * The choice a tap picked among a reply's choices (issue #510): the one
 * with the tapped id, when the tapped title is its label as shown, whole
 * or shortened with "…" (a list row's title). Anything else is no choice.
 */
export function matchTappedChoice<T extends { id: string; label: string }>(
  choices: readonly T[],
  tap: { id: string; title: string },
): T | null {
  const choice = choices.find((candidate) => candidate.id === tap.id);
  if (!choice) return null;
  const label = normalizeFlowText(choice.label);
  const title = tap.title.trim();
  if (normalizeFlowText(title) === label) return choice;
  if (!title.endsWith(CUT_MARK)) return null;
  const shown = normalizeFlowText(title.slice(0, -CUT_MARK.length));
  return shown && label.startsWith(shown) ? choice : null;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Checks and normalizes an answer to a question node. */
export function parseFlowAnswer(
  kind: AgentFlowAnswerKind,
  text: string,
): { ok: true; value: string } | { ok: false } {
  const value = text.trim();
  if (!value) return { ok: false };
  switch (kind) {
    case "email": {
      const email = value.toLowerCase();
      return email.length <= 254 && EMAIL_PATTERN.test(email)
        ? { ok: true, value: email }
        : { ok: false };
    }
    case "phone": {
      const digits = latinDigits(value).replace(/[\s().-]/g, "");
      return /^\+?\d{7,15}$/.test(digits)
        ? { ok: true, value: digits }
        : { ok: false };
    }
    case "number": {
      const number = latinDigits(value).replace("٫", ".").replace(",", ".");
      return /^-?\d+(\.\d+)?$/.test(number)
        ? { ok: true, value: String(Number(number)) }
        : { ok: false };
    }
    default:
      return { ok: true, value: value.slice(0, FLOW_VARIABLE_MAX_LENGTH) };
  }
}

/** `{{name}}` placeholders filled from the run's variables. */
export function interpolateFlowText(
  text: string,
  variables: Readonly<Record<string, string>>,
): string {
  return text.replace(
    /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g,
    (_, name: string) => variables[name] ?? "",
  );
}

function evaluateCondition(
  condition: Extract<AgentFlowNode, { type: "condition" }>["data"],
  variables: Readonly<Record<string, string>>,
): boolean {
  const actual = normalizeFlowText(variables[condition.variable] ?? "");
  const expected = normalizeFlowText(condition.value ?? "");
  switch (condition.operator) {
    case "equals":
      return actual === expected;
    case "not_equals":
      return actual !== expected;
    case "contains":
      return expected.length > 0 && actual.includes(expected);
    case "is_set":
      return actual.length > 0;
    case "is_not_set":
      return actual.length === 0;
    case "greater_than":
    case "less_than": {
      const a = Number(actual);
      const b = Number(expected);
      if (!actual || !expected || Number.isNaN(a) || Number.isNaN(b)) {
        return false;
      }
      return condition.operator === "greater_than" ? a > b : a < b;
    }
  }
}

/** The response's top-level text, number and boolean fields as variables. */
function savedFields(prefix: string, body: unknown): Record<string, string> {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) {
    if (Object.keys(fields).length >= FLOW_SAVED_FIELDS_MAX) break;
    if (!/^[A-Za-z0-9_]{1,32}$/.test(key)) continue;
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      fields[`${prefix}_${key}`] = String(value).slice(
        0,
        FLOW_VARIABLE_MAX_LENGTH,
      );
    }
  }
  return fields;
}
