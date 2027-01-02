import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FLOW_TEMPLATES, flowTemplate } from "./flow-templates";
import {
  addFlowNode,
  createFlowNode,
  exitTarget,
  FLOW_BUTTON_LABEL_MAX_LENGTH,
  FLOW_NEXT,
  FLOW_NODE_WIDTH,
  FLOW_PALETTE,
  flowListProblems,
  flowProblems,
  mirrorX,
  moveFlowNode,
  newFlowDraft,
  nodeExits,
  orderedSteps,
  parseKeywords,
  removeFlowNode,
  savedFlowSchema,
  setExit,
  toFlowsPayload,
  updateFlowNode,
  withFlow,
} from "./flows";

import type { TemplateTexts } from "./flow-templates";
import type { FlowDraft, FlowNode, MakeId } from "./flows";

const counterId = (): MakeId => {
  let n = 0;
  return (prefix) => `${prefix}_${(n += 1)}`;
};

const NO_TOOLS = new Set<string>();

/** A start → message → end flow. */
function linear(): FlowDraft {
  return {
    name: "Greeting",
    enabled: true,
    trigger: { type: "keyword", keywords: ["hi"] },
    nodes: [
      { id: "s", type: "start", position: { x: 0, y: 0 }, data: {} },
      {
        id: "m",
        type: "message",
        position: { x: 0, y: 150 },
        data: { text: "Hello" },
      },
      { id: "e", type: "end", position: { x: 0, y: 300 }, data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourceHandle: FLOW_NEXT, target: "m" },
      { id: "e2", source: "m", sourceHandle: FLOW_NEXT, target: "e" },
    ],
  };
}

type Tree = { [key: string]: string | Tree };

const dashboard = (locale: "en" | "ar"): Tree =>
  JSON.parse(
    readFileSync(
      join(
        __dirname,
        "../../../../../../packages/i18n/src/translations",
        locale,
        "dashboard.json",
      ),
      "utf8",
    ),
  ) as Tree;

/** The templates' texts as the view passes them (`{{name}}` kept). */
function textsFor(locale: "en" | "ar"): TemplateTexts {
  const root = dashboard(locale);
  const pick = (kind: string) => (key: string) => {
    const agents = root.agents as Tree;
    const flows = agents.flows as Tree;
    const templates = flows.templates as Tree;
    const value = (templates[kind] as Tree)[key];
    if (typeof value !== "string") throw new Error(`missing ${kind}.${key}`);
    return value;
  };
  return {
    leadCapture: pick("leadCapture"),
    faqMenu: pick("faqMenu"),
    booking: pick("booking"),
  };
}

/** The server's graph rules (packages/api agents/flows.ts flowGraphProblems). */
function graphProblems(flow: FlowDraft): string[] {
  const problems: string[] = [];
  const nodes = new Map(flow.nodes.map((node) => [node.id, node]));
  if (nodes.size !== flow.nodes.length) problems.push("duplicate node id");
  if (flow.nodes.filter((n) => n.type === "start").length !== 1) {
    problems.push("start count");
  }
  if (new Set(flow.edges.map((e) => e.id)).size !== flow.edges.length) {
    problems.push("duplicate edge id");
  }
  const exits = new Set<string>();
  for (const edge of flow.edges) {
    const source = nodes.get(edge.source);
    const target = nodes.get(edge.target);
    if (!source || !target) problems.push(`dangling ${edge.id}`);
    else {
      if (target.type === "start") problems.push(`into start ${edge.id}`);
      if (!nodeExits(source).includes(edge.sourceHandle)) {
        problems.push(`bad exit ${edge.id}`);
      }
    }
    const key = `${edge.source}:${edge.sourceHandle}`;
    if (exits.has(key)) problems.push(`two edges from ${key}`);
    exits.add(key);
  }
  const ids = /^[A-Za-z0-9_-]{1,64}$/;
  for (const node of flow.nodes) {
    if (!ids.test(node.id)) problems.push(`node id ${node.id}`);
  }
  for (const edge of flow.edges) {
    if (!ids.test(edge.id)) problems.push(`edge id ${edge.id}`);
  }
  return problems;
}

describe("flow drafts", () => {
  it("starts a blank flow with one start node and a starter button", () => {
    const flow = newFlowDraft("New flow", counterId());
    expect(flow.nodes).toEqual([
      { id: "start_1", type: "start", position: { x: 0, y: 0 }, data: {} },
    ]);
    expect(flow.trigger).toEqual({ type: "button", label: "New flow" });
    expect(flowProblems(flow, NO_TOOLS)).toEqual([
      { code: "startUnconnected", nodeId: "start_1" },
    ]);
  });

  it("creates every palette node with the exits the server expects", () => {
    const makeId = counterId();
    const exits = Object.fromEntries(
      FLOW_PALETTE.map((type) => {
        const node = createFlowNode(type, { x: 0, y: 0 }, makeId);
        return [type, nodeExits(node).length];
      }),
    );
    expect(exits).toEqual({
      message: 1,
      buttons: 1,
      question: 1,
      condition: 2,
      http: 2,
      handoff: 0,
      ai: 0,
      end: 0,
    });
  });

  it("adds a step below the selected one and connects its free exit", () => {
    const makeId = counterId();
    let flow = newFlowDraft("Lead", makeId);
    const added = addFlowNode(flow, "question", makeId, "start_1");
    flow = added.flow;
    expect(added.nodeId).toBe("question_2");
    expect(exitTarget(flow, "start_1", FLOW_NEXT)).toBe("question_2");
    expect(flow.nodes[1]?.position).toEqual({ x: 0, y: 150 });
    // Nothing selected: below the lowest step, not connected.
    const loose = addFlowNode(flow, "end", makeId, null);
    expect(loose.flow.nodes.at(-1)?.position).toEqual({ x: 0, y: 300 });
    expect(loose.flow.edges).toHaveLength(1);
  });

  it("keeps one edge per exit and never leads into start or itself", () => {
    const makeId = counterId();
    let flow = linear();
    flow = setExit(flow, "m", FLOW_NEXT, "e", makeId);
    expect(flow.edges.filter((e) => e.source === "m")).toHaveLength(1);
    expect(setExit(flow, "m", FLOW_NEXT, "s", makeId).edges).toHaveLength(1);
    expect(
      exitTarget(setExit(flow, "m", FLOW_NEXT, "m", makeId), "m", FLOW_NEXT),
    ).toBeNull();
    expect(
      exitTarget(setExit(flow, "m", FLOW_NEXT, null, makeId), "m", FLOW_NEXT),
    ).toBeNull();
    // An exit the node does not have is ignored.
    expect(setExit(flow, "m", "true", "e", makeId)).toBe(flow);
  });

  it("drops a removed button's edge and keeps the start node", () => {
    const makeId = counterId();
    const menu: FlowNode = {
      id: "menu",
      type: "buttons",
      position: { x: 0, y: 0 },
      data: {
        text: "Pick",
        buttons: [
          { id: "a", label: "A" },
          { id: "b", label: "B" },
        ],
      },
    };
    let flow: FlowDraft = { ...linear(), nodes: [...linear().nodes, menu] };
    flow = setExit(flow, "menu", "a", "m", makeId);
    flow = setExit(flow, "menu", "b", "e", makeId);
    flow = updateFlowNode(flow, {
      ...menu,
      data: { ...menu.data, buttons: [{ id: "a", label: "A" }] },
    });
    expect(
      flow.edges.filter((e) => e.source === "menu").map((e) => e.sourceHandle),
    ).toEqual(["a"]);
    expect(removeFlowNode(flow, "s")).toBe(flow);
    const without = removeFlowNode(flow, "m");
    expect(
      without.edges.some((e) => e.source === "m" || e.target === "m"),
    ).toBe(false);
  });

  it("mirrors x positions for RTL and maps them back", () => {
    expect(mirrorX(100, "ltr")).toBe(100);
    expect(mirrorX(0, "rtl")).toBe(-FLOW_NODE_WIDTH);
    expect(mirrorX(mirrorX(280, "rtl"), "rtl")).toBe(280);
    const moved = moveFlowNode(linear(), "m", { x: 10.6, y: 20.2 });
    expect(moved.nodes[1]?.position).toEqual({ x: 11, y: 20 });
  });

  it("reads keywords split by Latin or Arabic commas", () => {
    expect(parseKeywords(" book, حجز،موعد\nbook ,")).toEqual([
      "book",
      "حجز",
      "موعد",
    ]);
  });
});

describe("flow problems", () => {
  it("names each problem with the step to fix", () => {
    const makeId = counterId();
    const flow: FlowDraft = {
      ...linear(),
      name: " ",
      trigger: { type: "keyword", keywords: [] },
      nodes: [
        ...linear().nodes,
        createFlowNode("question", { x: 0, y: 0 }, makeId),
        {
          id: "b",
          type: "buttons",
          position: { x: 0, y: 0 },
          data: {
            text: "Pick",
            buttons: [
              { id: "x", label: "Same" },
              { id: "y", label: "same " },
              { id: "z", label: "x".repeat(FLOW_BUTTON_LABEL_MAX_LENGTH + 1) },
            ],
          },
        },
        {
          id: "c",
          type: "condition",
          position: { x: 0, y: 0 },
          data: { variable: "email", operator: "equals", value: "" },
        },
        {
          id: "h",
          type: "http",
          position: { x: 0, y: 0 },
          data: { toolId: "gone" },
        },
      ],
    };
    expect(flowProblems(flow, new Set(["tool_ok"]))).toEqual([
      { code: "nameRequired" },
      { code: "keywordsRequired" },
      { code: "textRequired", nodeId: "question_1" },
      { code: "variableInvalid", nodeId: "question_1" },
      { code: "buttonLabelTooLong", nodeId: "b" },
      { code: "buttonLabelDuplicate", nodeId: "b" },
      { code: "valueRequired", nodeId: "c" },
      { code: "toolUnavailable", nodeId: "h" },
    ]);
  });

  it("allows one enabled conversation start and distinct starter labels", () => {
    const start: FlowDraft = {
      ...linear(),
      id: "f1",
      trigger: { type: "conversation_start" },
    };
    const other: FlowDraft = { ...start, id: "f2" };
    expect(flowListProblems([start, other])).toEqual(["startTaken"]);
    expect(flowListProblems([start, { ...other, enabled: false }])).toEqual([]);
    const button = (id: string, label: string): FlowDraft => ({
      ...linear(),
      id,
      trigger: { type: "button", label },
    });
    expect(
      flowListProblems([button("a", "Quote"), button("b", " quote")]),
    ).toEqual(["labelTaken"]);
  });

  it("saves a new flow at the end and an edited one in place", () => {
    const a: FlowDraft = { ...linear(), id: "a" };
    const b: FlowDraft = { ...linear(), id: "b" };
    expect(
      withFlow([a, b], { ...a, name: "Edited" }).map((f) => f.name),
    ).toEqual(["Edited", "Greeting"]);
    expect(withFlow([a], { ...linear(), name: "New" })).toHaveLength(2);
    const [payload] = toFlowsPayload([
      {
        ...linear(),
        name: "  Spaced ",
        trigger: { type: "button", label: " Go " },
      },
    ]);
    expect(payload).not.toHaveProperty("id");
    expect(payload?.name).toBe("Spaced");
    expect(payload?.trigger).toEqual({ type: "button", label: "Go" });
  });

  it("reads saved flows the API returns (optional texts left out)", () => {
    const parsed = savedFlowSchema.parse({
      id: "f1",
      name: "Saved",
      enabled: true,
      trigger: { type: "conversation_start" },
      nodes: [
        { id: "s", type: "start", position: { x: 0, y: 0 }, data: {} },
        { id: "h", type: "handoff", position: { x: 0, y: 0 }, data: {} },
        {
          id: "x",
          type: "http",
          position: { x: 0, y: 0 },
          data: { toolId: null },
        },
      ],
      edges: [{ id: "e", source: "s", sourceHandle: "next", target: "h" }],
    });
    expect(parsed.nodes[1]).toEqual({
      id: "h",
      type: "handoff",
      position: { x: 0, y: 0 },
      data: {},
    });
  });
});

describe.each(["en", "ar"] as const)("%s templates", (locale) => {
  const texts = textsFor(locale);

  it.each(FLOW_TEMPLATES)("%s is ready to save", (kind) => {
    const flow = flowTemplate(kind, texts);
    expect(flowProblems(flow, NO_TOOLS)).toEqual([]);
    expect(graphProblems(flow)).toEqual([]);
    // Every step is reachable from the start.
    const seen = new Set<string>(["start"]);
    for (let changed = true; changed;) {
      changed = false;
      for (const edge of flow.edges) {
        if (seen.has(edge.source) && !seen.has(edge.target)) {
          seen.add(edge.target);
          changed = true;
        }
      }
    }
    expect([...seen].sort()).toEqual(flow.nodes.map((n) => n.id).sort());
  });

  it("covers lead capture, an FAQ menu with hand back, and a booking handoff", () => {
    const [lead, faq, booking] = FLOW_TEMPLATES.map((kind) =>
      flowTemplate(kind, texts),
    );
    const variables = lead?.nodes.flatMap((n) =>
      n.type === "question" ? [n.data.variable] : [],
    );
    expect(variables).toEqual(["name", "email", "phone"]);
    expect(faq?.trigger).toEqual({ type: "conversation_start" });
    expect(faq?.nodes.some((n) => n.type === "ai")).toBe(true);
    expect(booking?.nodes.some((n) => n.type === "handoff")).toBe(true);
    expect(
      booking?.trigger.type === "keyword" && booking.trigger.keywords.length,
    ).toBeGreaterThan(1);
    // Answers are inserted when the flow runs, not when it is created.
    const done = lead?.nodes.find((n) => n.id === "done");
    expect(done?.type === "end" && done.data.text).toContain("{{name}}");
    expect(
      flowListProblems(FLOW_TEMPLATES.map((kind) => flowTemplate(kind, texts))),
    ).toEqual([]);
  });
});

describe("the step list", () => {
  it("reads from the start outwards, then the loose steps", () => {
    const flow = linear();
    flow.nodes.push({
      id: "x",
      type: "ai",
      position: { x: 0, y: -100 },
      data: {},
    });
    flow.nodes.reverse();
    expect(orderedSteps(flow).map((s) => [s.node.id, s.isReached])).toEqual([
      ["s", true],
      ["m", true],
      ["e", true],
      ["x", false],
    ]);
  });
});
