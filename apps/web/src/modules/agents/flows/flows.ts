import * as z from "zod";

/**
 * Flows (issue #494): guided conversations the owner draws on a canvas.
 * Saved on a new agent version like procedures, so they go live when the
 * agent is published. Limits and graph rules mirror packages/api
 * agents/flows.ts; the server checks them again.
 */
export const FLOWS_MAX = 10;
export const FLOW_NODES_MAX = 40;
export const FLOW_NAME_MAX_LENGTH = 100;
export const FLOW_TEXT_MAX_LENGTH = 1000;
export const FLOW_BUTTONS_MAX = 10;
/** Fits a WhatsApp reply button. */
export const FLOW_BUTTON_LABEL_MAX_LENGTH = 20;
export const FLOW_KEYWORDS_MAX = 10;
export const FLOW_KEYWORD_MAX_LENGTH = 50;
export const FLOW_TRIGGER_LABEL_MAX_LENGTH = 60;
export const FLOW_VALUE_MAX_LENGTH = 200;
const FLOW_VARIABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;

/** The single exit of a node that has one. */
export const FLOW_NEXT = "next";
export const FLOW_CONDITION_EXITS = ["true", "false"] as const;
export const FLOW_HTTP_EXITS = ["success", "failure"] as const;

/** Canvas width of a node; positions are mirrored around it in RTL. */
export const FLOW_NODE_WIDTH = 240;
const ROW_GAP = 150;

/** What the palette adds (one start node comes with every flow). */
export const FLOW_PALETTE = [
  "message",
  "buttons",
  "question",
  "condition",
  "http",
  "handoff",
  "ai",
  "end",
] as const;

export const FLOW_ANSWER_KINDS = ["text", "email", "phone", "number"] as const;
export const FLOW_OPERATORS = [
  "equals",
  "not_equals",
  "contains",
  "is_set",
  "is_not_set",
  "greater_than",
  "less_than",
] as const;
/** Operators that compare against a value. */
const VALUE_OPERATORS = new Set<FlowOperator>([
  "equals",
  "not_equals",
  "contains",
  "greater_than",
  "less_than",
]);
export const FLOW_TRIGGER_TYPES = [
  "conversation_start",
  "keyword",
  "button",
] as const;

const positionSchema = z.object({ x: z.number(), y: z.number() });
const buttonSchema = z.object({ id: z.string(), label: z.string() });
const optionalText = z.string().optional();
const emptyData = z.object({}).catch({});
const nodeBase = { id: z.string(), position: positionSchema };

const flowNodeSchema = z.discriminatedUnion("type", [
  z.object({ ...nodeBase, type: z.literal("start"), data: emptyData }),
  z.object({
    ...nodeBase,
    type: z.literal("message"),
    data: z.object({ text: z.string() }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("buttons"),
    data: z.object({ text: z.string(), buttons: z.array(buttonSchema) }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("question"),
    data: z.object({
      text: z.string(),
      variable: z.string(),
      validation: z.enum(FLOW_ANSWER_KINDS),
      retryText: optionalText,
    }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("condition"),
    data: z.object({
      variable: z.string(),
      operator: z.enum(FLOW_OPERATORS),
      value: optionalText,
    }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("http"),
    data: z.object({
      toolId: z.string().nullable().default(null),
      saveAs: optionalText,
    }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("handoff"),
    data: z.object({ text: optionalText }).catch({}),
  }),
  z.object({ ...nodeBase, type: z.literal("ai"), data: emptyData }),
  z.object({
    ...nodeBase,
    type: z.literal("end"),
    data: z.object({ text: optionalText }).catch({}),
  }),
]);

const flowEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  sourceHandle: z.string().default(FLOW_NEXT),
  target: z.string(),
});

const flowTriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("conversation_start") }),
  z.object({ type: z.literal("keyword"), keywords: z.array(z.string()) }),
  z.object({ type: z.literal("button"), label: z.string() }),
]);

export const savedFlowSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  trigger: flowTriggerSchema,
  nodes: z.array(flowNodeSchema),
  edges: z.array(flowEdgeSchema),
});

export type SavedFlow = z.infer<typeof savedFlowSchema>;
export type FlowNode = z.infer<typeof flowNodeSchema>;
export type FlowNodeType = FlowNode["type"];
export type FlowEdge = z.infer<typeof flowEdgeSchema>;
export type FlowTrigger = z.infer<typeof flowTriggerSchema>;
export type FlowTriggerType = FlowTrigger["type"];
export type FlowButton = z.infer<typeof buttonSchema>;
export type FlowPosition = z.infer<typeof positionSchema>;
export type FlowAnswerKind = (typeof FLOW_ANSWER_KINDS)[number];
export type FlowOperator = (typeof FLOW_OPERATORS)[number];
export type PaletteNodeType = (typeof FLOW_PALETTE)[number];

/** A flow being edited: a new one has no id until the server gives one. */
export interface FlowDraft extends Omit<SavedFlow, "id"> {
  id?: string;
}

/** Ids for new nodes, edges and buttons (the API accepts `[A-Za-z0-9_-]`). */
export type MakeId = (prefix: string) => string;

export const makeFlowId: MakeId = (prefix) =>
  `${prefix}_${globalThis.crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

/** An empty flow: one start node, started by a starter button. */
export function newFlowDraft(name: string, makeId: MakeId): FlowDraft {
  return {
    name,
    enabled: true,
    trigger: {
      type: "button",
      label: name.slice(0, FLOW_TRIGGER_LABEL_MAX_LENGTH),
    },
    nodes: [
      {
        id: makeId("start"),
        type: "start",
        position: { x: 0, y: 0 },
        data: {},
      },
    ],
    edges: [],
  };
}

/** A node of `type` with empty fields, ready for the inspector. */
export function createFlowNode(
  type: PaletteNodeType,
  position: FlowPosition,
  makeId: MakeId,
): FlowNode {
  const id = makeId(type);
  switch (type) {
    case "message":
      return { id, type, position, data: { text: "" } };
    case "buttons":
      return {
        id,
        type,
        position,
        data: { text: "", buttons: [{ id: makeId("btn"), label: "" }] },
      };
    case "question":
      return {
        id,
        type,
        position,
        data: { text: "", variable: "", validation: "text" },
      };
    case "condition":
      return {
        id,
        type,
        position,
        data: { variable: "", operator: "equals", value: "" },
      };
    case "http":
      return { id, type, position, data: { toolId: null } };
    case "handoff":
    case "end":
      return { id, type, position, data: {} };
    case "ai":
      return { id, type, position, data: {} };
  }
}

/** The exits a node's edges leave from (buttons: one per button). */
export function nodeExits(node: FlowNode): string[] {
  switch (node.type) {
    case "buttons":
      return node.data.buttons.map((button) => button.id);
    case "condition":
      return [...FLOW_CONDITION_EXITS];
    case "http":
      return [...FLOW_HTTP_EXITS];
    case "handoff":
    case "ai":
    case "end":
      return [];
    default:
      return [FLOW_NEXT];
  }
}

/** Where an exit leads, or null when it is not connected. */
export function exitTarget(
  flow: Pick<FlowDraft, "edges">,
  nodeId: string,
  exit: string,
): string | null {
  return (
    flow.edges.find(
      (edge) => edge.source === nodeId && edge.sourceHandle === exit,
    )?.target ?? null
  );
}

/**
 * Points one exit at `target` (null disconnects it). An exit has one edge;
 * nothing leads into the start node or from a node to itself.
 */
export function setExit(
  flow: FlowDraft,
  nodeId: string,
  exit: string,
  target: string | null,
  makeId: MakeId,
): FlowDraft {
  const source = flow.nodes.find((node) => node.id === nodeId);
  if (!source || !nodeExits(source).includes(exit)) return flow;
  const rest = flow.edges.filter(
    (edge) => !(edge.source === nodeId && edge.sourceHandle === exit),
  );
  const into = target ? flow.nodes.find((node) => node.id === target) : null;
  if (!into || into.type === "start" || into.id === nodeId) {
    return { ...flow, edges: rest };
  }
  return {
    ...flow,
    edges: [
      ...rest,
      {
        id: makeId("edge"),
        source: nodeId,
        sourceHandle: exit,
        target: into.id,
      },
    ],
  };
}

/** Adds a node below the lowest one, connected from `after`'s free exit. */
export function addFlowNode(
  flow: FlowDraft,
  type: PaletteNodeType,
  makeId: MakeId,
  after?: string | null,
): { flow: FlowDraft; nodeId: string } {
  const from = after ? flow.nodes.find((node) => node.id === after) : null;
  const lowest = Math.max(...flow.nodes.map((node) => node.position.y), 0);
  const position = from
    ? { x: from.position.x, y: from.position.y + ROW_GAP }
    : { x: 0, y: lowest + ROW_GAP };
  if (from && flow.nodes.some((n) => samePlace(n.position, position))) {
    position.y = lowest + ROW_GAP;
  }
  const node = createFlowNode(type, position, makeId);
  let next: FlowDraft = { ...flow, nodes: [...flow.nodes, node] };
  const freeExit = from
    ? nodeExits(from).find((exit) => exitTarget(flow, from.id, exit) === null)
    : undefined;
  if (from && freeExit)
    next = setExit(next, from.id, freeExit, node.id, makeId);
  return { flow: next, nodeId: node.id };
}

/** Replaces a node; edges from exits it no longer has are dropped. */
export function updateFlowNode(flow: FlowDraft, node: FlowNode): FlowDraft {
  const exits = new Set(nodeExits(node));
  return {
    ...flow,
    nodes: flow.nodes.map((n) => (n.id === node.id ? node : n)),
    edges: flow.edges.filter(
      (edge) => edge.source !== node.id || exits.has(edge.sourceHandle),
    ),
  };
}

/** Removes a node and its edges; the start node stays. */
export function removeFlowNode(flow: FlowDraft, nodeId: string): FlowDraft {
  const node = flow.nodes.find((n) => n.id === nodeId);
  if (!node || node.type === "start") return flow;
  return {
    ...flow,
    nodes: flow.nodes.filter((n) => n.id !== nodeId),
    edges: flow.edges.filter(
      (edge) => edge.source !== nodeId && edge.target !== nodeId,
    ),
  };
}

export function moveFlowNode(
  flow: FlowDraft,
  nodeId: string,
  position: FlowPosition,
): FlowDraft {
  return {
    ...flow,
    nodes: flow.nodes.map((n) =>
      n.id === nodeId ? { ...n, position: roundPosition(position) } : n,
    ),
  };
}

/**
 * Canvas x for a stored x: in RTL the graph is mirrored so it reads from
 * the right. The same call maps a canvas x back (it is its own inverse).
 */
export function mirrorX(x: number, dir: "ltr" | "rtl"): number {
  return dir === "rtl" ? -x - FLOW_NODE_WIDTH : x;
}

/** Keywords typed with commas (Latin or Arabic) or one per line. */
export function parseKeywords(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,،\n]/)
        .map((keyword) => keyword.trim())
        .filter(Boolean),
    ),
  ];
}

export type FlowProblemCode =
  | "nameRequired"
  | "nameTooLong"
  | "keywordsRequired"
  | "tooManyKeywords"
  | "keywordTooLong"
  | "labelRequired"
  | "labelTooLong"
  | "tooManyNodes"
  | "startUnconnected"
  | "textRequired"
  | "textTooLong"
  | "buttonsRequired"
  | "tooManyButtons"
  | "buttonLabelRequired"
  | "buttonLabelTooLong"
  | "buttonLabelDuplicate"
  | "variableInvalid"
  | "valueRequired"
  | "valueTooLong"
  | "toolRequired"
  | "toolUnavailable";

/** Problems of the start itself, shown with the Start step. */
export const FLOW_TRIGGER_PROBLEMS: ReadonlySet<FlowProblemCode> =
  new Set<FlowProblemCode>([
    "keywordsRequired",
    "tooManyKeywords",
    "keywordTooLong",
    "labelRequired",
    "labelTooLong",
  ]);

export interface FlowProblem {
  code: FlowProblemCode;
  /** The node to fix; none for the flow's own settings. */
  nodeId?: string;
}

/**
 * What stops a flow from saving. `toolIds` are the agent's enabled
 * actions: an HTTP node must use one of them.
 */
export function flowProblems(
  flow: FlowDraft,
  toolIds: ReadonlySet<string>,
): FlowProblem[] {
  const problems: FlowProblem[] = [];
  const name = flow.name.trim();
  if (!name) problems.push({ code: "nameRequired" });
  else if (name.length > FLOW_NAME_MAX_LENGTH)
    problems.push({ code: "nameTooLong" });

  if (flow.trigger.type === "keyword") {
    const { keywords } = flow.trigger;
    if (keywords.length === 0) problems.push({ code: "keywordsRequired" });
    if (keywords.length > FLOW_KEYWORDS_MAX)
      problems.push({ code: "tooManyKeywords" });
    if (keywords.some((k) => k.length > FLOW_KEYWORD_MAX_LENGTH)) {
      problems.push({ code: "keywordTooLong" });
    }
  } else if (flow.trigger.type === "button") {
    const label = flow.trigger.label.trim();
    if (!label) problems.push({ code: "labelRequired" });
    else if (label.length > FLOW_TRIGGER_LABEL_MAX_LENGTH) {
      problems.push({ code: "labelTooLong" });
    }
  }

  if (flow.nodes.length > FLOW_NODES_MAX)
    problems.push({ code: "tooManyNodes" });
  const start = flow.nodes.find((node) => node.type === "start");
  if (start && exitTarget(flow, start.id, FLOW_NEXT) === null) {
    problems.push({ code: "startUnconnected", nodeId: start.id });
  }

  for (const node of flow.nodes) {
    for (const code of nodeProblems(node, toolIds)) {
      problems.push({ code, nodeId: node.id });
    }
  }
  return problems;
}

function nodeProblems(
  node: FlowNode,
  toolIds: ReadonlySet<string>,
): FlowProblemCode[] {
  const problems: FlowProblemCode[] = [];
  const text = (value: string | undefined, required: boolean) => {
    const trimmed = (value ?? "").trim();
    if (required && !trimmed) problems.push("textRequired");
    if (trimmed.length > FLOW_TEXT_MAX_LENGTH) problems.push("textTooLong");
  };
  const variable = (value: string) => {
    if (!FLOW_VARIABLE_PATTERN.test(value.trim()))
      problems.push("variableInvalid");
  };
  switch (node.type) {
    case "message":
      text(node.data.text, true);
      break;
    case "buttons": {
      text(node.data.text, true);
      const labels = node.data.buttons.map((b) => b.label.trim());
      if (labels.length === 0) problems.push("buttonsRequired");
      if (labels.length > FLOW_BUTTONS_MAX) problems.push("tooManyButtons");
      if (labels.some((label) => !label)) problems.push("buttonLabelRequired");
      if (labels.some((label) => label.length > FLOW_BUTTON_LABEL_MAX_LENGTH)) {
        problems.push("buttonLabelTooLong");
      }
      const keys = labels.filter(Boolean).map((l) => l.toLocaleLowerCase());
      if (new Set(keys).size !== keys.length)
        problems.push("buttonLabelDuplicate");
      break;
    }
    case "question":
      text(node.data.text, true);
      text(node.data.retryText, false);
      variable(node.data.variable);
      break;
    case "condition": {
      variable(node.data.variable);
      const value = (node.data.value ?? "").trim();
      if (VALUE_OPERATORS.has(node.data.operator) && !value) {
        problems.push("valueRequired");
      }
      if (value.length > FLOW_VALUE_MAX_LENGTH) problems.push("valueTooLong");
      break;
    }
    case "http":
      if (!node.data.toolId) problems.push("toolRequired");
      else if (!toolIds.has(node.data.toolId)) problems.push("toolUnavailable");
      if (node.data.saveAs?.trim()) variable(node.data.saveAs);
      break;
    case "handoff":
    case "end":
      text(node.data.text, false);
      break;
    default:
      break;
  }
  return problems;
}

export type FlowListProblem = "tooMany" | "startTaken" | "labelTaken";

/**
 * Rules across the agent's flows: one enabled flow per conversation start
 * and per starter button label.
 */
export function flowListProblems(
  flows: readonly FlowDraft[],
): FlowListProblem[] {
  const problems: FlowListProblem[] = [];
  if (flows.length > FLOWS_MAX) problems.push("tooMany");
  const enabled = flows.filter((flow) => flow.enabled);
  const starts = enabled.filter((f) => f.trigger.type === "conversation_start");
  if (starts.length > 1) problems.push("startTaken");
  const labels = enabled.flatMap((flow) =>
    flow.trigger.type === "button"
      ? [flow.trigger.label.trim().toLocaleLowerCase()]
      : [],
  );
  if (new Set(labels).size !== labels.length) problems.push("labelTaken");
  return problems;
}

/** The list with `draft` saved in place (or added when it is new). */
export function withFlow(
  flows: readonly FlowDraft[],
  draft: FlowDraft,
): FlowDraft[] {
  if (!draft.id) return [...flows, draft];
  return flows.map((flow) => (flow.id === draft.id ? draft : flow));
}

/** What PATCH /agents/:id takes under `flows`: trimmed texts. */
export function toFlowsPayload(flows: readonly FlowDraft[]): FlowDraft[] {
  return flows.map((flow) => ({
    ...(flow.id ? { id: flow.id } : {}),
    name: flow.name.trim(),
    enabled: flow.enabled,
    trigger: trimTrigger(flow.trigger),
    nodes: flow.nodes,
    edges: flow.edges,
  }));
}

function trimTrigger(trigger: FlowTrigger): FlowTrigger {
  if (trigger.type === "keyword") {
    return { type: "keyword", keywords: trigger.keywords.map((k) => k.trim()) };
  }
  if (trigger.type === "button") {
    return { type: "button", label: trigger.label.trim() };
  }
  return trigger;
}

function samePlace(a: FlowPosition, b: FlowPosition): boolean {
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;
}

function roundPosition(position: FlowPosition): FlowPosition {
  return { x: Math.round(position.x), y: Math.round(position.y) };
}

export interface OrderedStep {
  node: FlowNode;
  /** False when no path from the start reaches it. */
  isReached: boolean;
}

/** The steps as a list reads them: from the start outwards, then loose ones. */
export function orderedSteps(flow: FlowDraft): OrderedStep[] {
  const byId = new Map(flow.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const reached: OrderedStep[] = [];
  const queue: FlowNode[] = flow.nodes.filter((node) => node.type === "start");
  for (const start of queue) seen.add(start.id);
  // The queue grows while it is read: breadth first.
  for (const node of queue) {
    reached.push({ node, isReached: true });
    for (const exit of nodeExits(node)) {
      const next = byId.get(exitTarget(flow, node.id, exit) ?? "");
      if (next && !seen.has(next.id)) {
        seen.add(next.id);
        queue.push(next);
      }
    }
  }
  const loose = flow.nodes
    .filter((node) => !seen.has(node.id))
    .sort((a, b) => a.position.y - b.position.y);
  return [...reached, ...loose.map((node) => ({ node, isReached: false }))];
}
