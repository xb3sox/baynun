import { describe, expect, it } from "vitest";

import { agentFlowsSchema, flowToolReferences, normalizeFlows } from "./flows";
import { findUnavailableProcedureTools } from "./procedures";

const at = { x: 0, y: 0 };

function validFlow(overrides: Record<string, unknown> = {}) {
  return {
    name: "FAQ menu",
    trigger: { type: "keyword", keywords: ["menu"] },
    nodes: [
      { id: "start", type: "start", position: at, data: {} },
      {
        id: "menu",
        type: "buttons",
        position: { x: 240, y: 0 },
        data: {
          text: "How can we help?",
          buttons: [
            { id: "hours", label: "Opening hours" },
            { id: "ai", label: "Something else" },
          ],
        },
      },
      {
        id: "hours_text",
        type: "message",
        position: at,
        data: { text: "We open 9 to 5." },
      },
      { id: "to_ai", type: "ai", position: at },
      {
        id: "lookup",
        type: "http",
        position: at,
        data: { toolId: "tool_1", saveAs: "" },
      },
    ],
    edges: [
      { id: "e1", source: "start", target: "menu" },
      { id: "e2", source: "menu", sourceHandle: "hours", target: "hours_text" },
      { id: "e3", source: "menu", sourceHandle: "ai", target: "to_ai" },
      { id: "e4", source: "hours_text", target: "lookup" },
    ],
    ...overrides,
  };
}

function problems(input: unknown): string[] {
  const parsed = agentFlowsSchema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((i) => i.message);
}

describe("agentFlowsSchema (issue #494)", () => {
  it("accepts a sound flow and fills defaults", () => {
    const parsed = agentFlowsSchema.parse([validFlow()]);
    const [flow] = normalizeFlows(parsed);
    expect(flow?.id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(flow?.enabled).toBe(true);
    expect(flow?.edges[0]?.sourceHandle).toBe("next");
    expect(flow?.nodes.find((n) => n.id === "to_ai")?.data).toEqual({});
    expect(flow?.nodes.find((n) => n.id === "lookup")?.data).toEqual({
      toolId: "tool_1",
    });
  });

  it("keeps a flow's id across saves", () => {
    const [flow] = normalizeFlows(
      agentFlowsSchema.parse([validFlow({ id: "flow_keep" })]),
    );
    expect(flow?.id).toBe("flow_keep");
  });

  it("rejects broken graphs", () => {
    const flow = validFlow();
    expect(
      problems([
        {
          ...flow,
          nodes: [
            ...flow.nodes,
            { id: "start2", type: "start", position: at, data: {} },
          ],
        },
      ]),
    ).toContain("A flow needs exactly one start node");
    expect(
      problems([
        {
          ...flow,
          edges: [
            ...flow.edges,
            { id: "e9", source: "menu", sourceHandle: "nope", target: "to_ai" },
          ],
        },
      ]).join(),
    ).toMatch(/unknown exit/);
    expect(
      problems([
        {
          ...flow,
          edges: [
            ...flow.edges,
            {
              id: "e9",
              source: "menu",
              sourceHandle: "hours",
              target: "to_ai",
            },
          ],
        },
      ]).join(),
    ).toMatch(/has two edges/);
    expect(
      problems([
        {
          ...flow,
          edges: [
            ...flow.edges,
            { id: "e9", source: "hours_text", target: "start" },
          ],
        },
      ]).join(),
    ).toMatch(/into the start node/);
    expect(
      problems([
        {
          ...flow,
          edges: [{ id: "e9", source: "start", target: "ghost" }],
        },
      ]).join(),
    ).toMatch(/missing node/);
    expect(
      problems([
        {
          ...flow,
          edges: [...flow.edges, { id: "e9", source: "to_ai", target: "menu" }],
        },
      ]).join(),
    ).toMatch(/unknown exit/);
  });

  it("keeps quick replies within WhatsApp's limits", () => {
    const withButtons = (buttons: Array<{ id: string; label: string }>) =>
      validFlow({
        nodes: [
          { id: "start", type: "start", position: at, data: {} },
          {
            id: "menu",
            type: "buttons",
            position: at,
            data: { text: "Pick", buttons },
          },
        ],
        edges: [],
      });
    expect(
      problems([withButtons([{ id: "a", label: "x".repeat(21) }])]),
    ).not.toEqual([]);
    expect(
      problems([
        withButtons(
          Array.from({ length: 11 }, (_, i) => ({
            id: `b${i}`,
            label: `${i}`,
          })),
        ),
      ]),
    ).not.toEqual([]);
    expect(
      problems([
        withButtons([
          { id: "a", label: "Yes" },
          { id: "b", label: " yes " },
        ]),
      ]).join(),
    ).toMatch(/labels must be different/);
  });

  it("rejects unknown variables names and node types", () => {
    const flow = validFlow();
    expect(
      problems([
        {
          ...flow,
          nodes: [
            ...flow.nodes,
            {
              id: "q",
              type: "question",
              position: at,
              data: { text: "Name?", variable: "1 bad", validation: "text" },
            },
          ],
        },
      ]),
    ).not.toEqual([]);
    expect(
      problems([
        {
          ...flow,
          nodes: [...flow.nodes, { id: "x", type: "script", position: at }],
        },
      ]),
    ).not.toEqual([]);
  });

  it("allows one conversation-start flow and distinct starter buttons", () => {
    const start = (id: string, enabled = true) =>
      validFlow({ id, enabled, trigger: { type: "conversation_start" } });
    expect(problems([start("a"), start("b")]).join()).toMatch(
      /Only one enabled flow/,
    );
    expect(problems([start("a"), start("b", false)])).toEqual([]);
    const button = (id: string, label: string) =>
      validFlow({ id, trigger: { type: "button", label } });
    expect(
      problems([button("a", "Book"), button("b", " book ")]).join(),
    ).toMatch(/different starter button labels/);
    expect(problems([start("a"), start("a", false)]).join()).toMatch(
      /ids must be unique/,
    );
  });
});

describe("flow tool references (issue #494)", () => {
  it("checks HTTP nodes with the procedures' tool rule", () => {
    const flows = normalizeFlows(
      agentFlowsSchema.parse([validFlow({ id: "f1" })]),
    );
    const refs = flowToolReferences(flows);
    expect(refs).toEqual([
      {
        id: "flow:f1",
        name: "FAQ menu",
        trigger: "",
        steps: [{ instruction: "lookup", toolId: "tool_1" }],
      },
    ]);
    expect(findUnavailableProcedureTools(refs, new Set())).toEqual(["tool_1"]);
    expect(findUnavailableProcedureTools(refs, new Set(["tool_1"]))).toEqual(
      [],
    );
    // Already named by this flow in the latest version: not checked again.
    expect(findUnavailableProcedureTools(refs, new Set(), refs)).toEqual([]);
  });
});
