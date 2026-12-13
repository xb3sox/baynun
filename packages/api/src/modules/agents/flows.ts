import * as z from "zod";

import { generateId } from "@workspace/shared/utils";

import type {
  AgentFlow,
  AgentFlowNode,
  AgentProcedure,
} from "@workspace/db/schema";

/**
 * Flows an owner builds on the canvas (issue #494). Saved on a new agent
 * version, like procedures, so they go live on publish and move with
 * versions (restore). Limits are mirrored by the dashboard editor and keep
 * every channel within its limits: a quick reply label fits a WhatsApp
 * reply button (20 characters), a node's text an interactive message body
 * (1024) and a node's choices a WhatsApp list (10 rows).
 */
export const FLOWS_MAX = 10;
export const FLOW_NODES_MAX = 40;
export const FLOW_EDGES_MAX = 80;
export const FLOW_NAME_MAX_LENGTH = 100;
export const FLOW_TEXT_MAX_LENGTH = 1000;
export const FLOW_BUTTONS_MAX = 10;
export const FLOW_BUTTON_LABEL_MAX_LENGTH = 20;
export const FLOW_KEYWORDS_MAX = 10;
export const FLOW_KEYWORD_MAX_LENGTH = 50;
export const FLOW_TRIGGER_LABEL_MAX_LENGTH = 60;
export const FLOW_VALUE_MAX_LENGTH = 200;

/** Variable names: `{{name}}` in texts, lead fields `name`, `email`, `phone`. */
export const FLOW_VARIABLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const FLOW_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const POSITION_LIMIT = 100_000;

/** The handles a node's edges may leave from (buttons: their ids). */
export const FLOW_SINGLE_EXIT = "next";
export const FLOW_CONDITION_HANDLES = ["true", "false"] as const;
export const FLOW_HTTP_HANDLES = ["success", "failure"] as const;

const idSchema = z.string().regex(FLOW_ID_PATTERN);
const variableSchema = z.string().trim().regex(FLOW_VARIABLE_PATTERN);
const textSchema = z.string().trim().min(1).max(FLOW_TEXT_MAX_LENGTH);
const optionalTextSchema = z
  .string()
  .trim()
  .max(FLOW_TEXT_MAX_LENGTH)
  .optional()
  .transform((value) => (value ? value : undefined));
const positionSchema = z.object({
  x: z.number().min(-POSITION_LIMIT).max(POSITION_LIMIT),
  y: z.number().min(-POSITION_LIMIT).max(POSITION_LIMIT),
});
const emptyDataSchema = z
  .object({})
  .strip()
  .default({})
  .transform((): Record<string, never> => ({}));

const nodeBase = { id: idSchema, position: positionSchema };

const flowNodeSchema = z.discriminatedUnion("type", [
  z.object({ ...nodeBase, type: z.literal("start"), data: emptyDataSchema }),
  z.object({
    ...nodeBase,
    type: z.literal("message"),
    data: z.object({ text: textSchema }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("buttons"),
    data: z.object({
      text: textSchema,
      buttons: z
        .array(
          z.object({
            id: idSchema,
            label: z.string().trim().min(1).max(FLOW_BUTTON_LABEL_MAX_LENGTH),
          }),
        )
        .min(1)
        .max(FLOW_BUTTONS_MAX),
    }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("question"),
    data: z.object({
      text: textSchema,
      variable: variableSchema,
      validation: z.enum(["text", "email", "phone", "number"]),
      retryText: optionalTextSchema,
    }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("condition"),
    data: z.object({
      variable: variableSchema,
      operator: z.enum([
        "equals",
        "not_equals",
        "contains",
        "is_set",
        "is_not_set",
        "greater_than",
        "less_than",
      ]),
      value: z
        .string()
        .trim()
        .max(FLOW_VALUE_MAX_LENGTH)
        .optional()
        .transform((value) => value ?? undefined),
    }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("http"),
    data: z.object({
      toolId: z.string().trim().min(1).max(64).nullish().default(null),
      saveAs: z
        .union([variableSchema, z.literal("")])
        .optional()
        .transform((value) => (value ? value : undefined)),
    }),
  }),
  z.object({
    ...nodeBase,
    type: z.literal("handoff"),
    data: z.object({ text: optionalTextSchema }).default({ text: undefined }),
  }),
  z.object({ ...nodeBase, type: z.literal("ai"), data: emptyDataSchema }),
  z.object({
    ...nodeBase,
    type: z.literal("end"),
    data: z.object({ text: optionalTextSchema }).default({ text: undefined }),
  }),
]);

const flowEdgeSchema = z.object({
  id: idSchema,
  source: idSchema,
  sourceHandle: z.string().regex(FLOW_ID_PATTERN).default(FLOW_SINGLE_EXIT),
  target: idSchema,
});

const flowTriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("conversation_start") }),
  z.object({
    type: z.literal("keyword"),
    keywords: z
      .array(z.string().trim().min(1).max(FLOW_KEYWORD_MAX_LENGTH))
      .min(1)
      .max(FLOW_KEYWORDS_MAX),
  }),
  z.object({
    type: z.literal("button"),
    label: z.string().trim().min(1).max(FLOW_TRIGGER_LABEL_MAX_LENGTH),
  }),
]);

export const agentFlowSchema = z
  .object({
    /** Kept across edits; a new flow gets one from the server. */
    id: idSchema.optional(),
    name: z.string().trim().min(1).max(FLOW_NAME_MAX_LENGTH),
    enabled: z.boolean().default(true),
    trigger: flowTriggerSchema,
    nodes: z.array(flowNodeSchema).min(1).max(FLOW_NODES_MAX),
    edges: z.array(flowEdgeSchema).max(FLOW_EDGES_MAX),
  })
  .superRefine((flow, ctx) => {
    for (const message of flowGraphProblems(flow)) {
      ctx.addIssue({ code: "custom", message });
    }
  });

/** The whole list replaces the saved one (create, edit and delete alike). */
export const agentFlowsSchema = z
  .array(agentFlowSchema)
  .max(FLOWS_MAX)
  .superRefine((list, ctx) => {
    const ids = list.flatMap((flow) => (flow.id ? [flow.id] : []));
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: "Flow ids must be unique" });
    }
    const enabled = list.filter((flow) => flow.enabled);
    const starts = enabled.filter(
      (flow) => flow.trigger.type === "conversation_start",
    );
    if (starts.length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "Only one enabled flow can start with the conversation",
      });
    }
    const labels = enabled.flatMap((flow) =>
      flow.trigger.type === "button"
        ? [normalizeLabel(flow.trigger.label)]
        : [],
    );
    if (new Set(labels).size !== labels.length) {
      ctx.addIssue({
        code: "custom",
        message: "Enabled flows need different starter button labels",
      });
    }
  });

export type AgentFlowsInput = z.infer<typeof agentFlowsSchema>;
type AgentFlowInput = z.infer<typeof agentFlowSchema>;

/** Stored shape: every flow has an id. */
export function normalizeFlows(input: AgentFlowsInput): AgentFlow[] {
  return input.map((flow) => ({
    id: flow.id ?? generateId(),
    name: flow.name,
    enabled: flow.enabled,
    trigger: flow.trigger,
    nodes: flow.nodes as AgentFlowNode[],
    edges: flow.edges,
  }));
}

/**
 * The flows' HTTP nodes as procedure-shaped tool references, so saving
 * flows checks tools with the same rule as procedures
 * (`findUnavailableProcedureTools`): only enabled actions of this agent,
 * and a tool a flow already named is not checked again.
 */
export function flowToolReferences(
  flows: readonly Pick<AgentFlow, "id" | "name" | "nodes">[],
): AgentProcedure[] {
  return flows.map((flow) => ({
    id: `flow:${flow.id}`,
    name: flow.name,
    trigger: "",
    steps: flow.nodes.flatMap((node) =>
      node.type === "http" && node.data.toolId
        ? [{ instruction: node.id, toolId: node.data.toolId }]
        : [],
    ),
  }));
}

/** Labels compare without case or surrounding space. */
function normalizeLabel(label: string): string {
  return label.trim().toLocaleLowerCase();
}

/** The handles `node` may have outgoing edges from. */
export function flowNodeHandles(node: {
  type: AgentFlowNode["type"];
  data: unknown;
}): string[] {
  switch (node.type) {
    case "buttons":
      return (node.data as { buttons: Array<{ id: string }> }).buttons.map(
        (button) => button.id,
      );
    case "condition":
      return [...FLOW_CONDITION_HANDLES];
    case "http":
      return [...FLOW_HTTP_HANDLES];
    case "handoff":
    case "ai":
    case "end":
      return [];
    default:
      return [FLOW_SINGLE_EXIT];
  }
}

/** Structural problems of one flow (empty when the graph is sound). */
export function flowGraphProblems(
  flow: Pick<AgentFlowInput, "nodes" | "edges">,
): string[] {
  const problems: string[] = [];
  const nodes = new Map(flow.nodes.map((node) => [node.id, node]));
  if (nodes.size !== flow.nodes.length)
    problems.push("Node ids must be unique");
  const starts = flow.nodes.filter((node) => node.type === "start");
  if (starts.length !== 1) problems.push("A flow needs exactly one start node");
  if (new Set(flow.edges.map((edge) => edge.id)).size !== flow.edges.length) {
    problems.push("Edge ids must be unique");
  }
  for (const node of flow.nodes) {
    if (node.type !== "buttons") continue;
    const ids = node.data.buttons.map((button) => button.id);
    const labels = node.data.buttons.map((button) =>
      normalizeLabel(button.label),
    );
    if (new Set(ids).size !== ids.length) {
      problems.push(`Button ids must be unique (node ${node.id})`);
    }
    if (new Set(labels).size !== labels.length) {
      problems.push(`Button labels must be different (node ${node.id})`);
    }
  }
  const exits = new Set<string>();
  for (const edge of flow.edges) {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target) {
      problems.push(`Edge ${edge.id} connects a missing node`);
      continue;
    }
    if (target.type === "start") {
      problems.push(`Edge ${edge.id} cannot lead into the start node`);
    }
    if (!flowNodeHandles(source).includes(edge.sourceHandle)) {
      problems.push(`Edge ${edge.id} leaves ${source.id} from an unknown exit`);
    }
    const exit = `${edge.source}\u0000${edge.sourceHandle}`;
    if (exits.has(exit)) {
      problems.push(`Exit ${edge.sourceHandle} of ${source.id} has two edges`);
    }
    exits.add(exit);
  }
  return problems;
}
