import { describe, expect, it } from "vitest";

import { estimateHeight, routeWires, spaceOut, wirePath } from "./flow-layout";
import { FLOW_TEMPLATES, flowTemplate } from "./flow-templates";
import {
  addFlowNode,
  FLOW_NODE_WIDTH,
  makeFlowId,
  mirrorX,
  newFlowDraft,
  nodeExits,
} from "./flows";

import type { FlowBox, FlowWire } from "./flow-layout";
import type { TemplateTexts } from "./flow-templates";
import type { FlowDraft } from "./flows";

const TEXTS: TemplateTexts = {
  leadCapture: (key) => key,
  faqMenu: (key) => key,
  booking: (key) => key,
};

const exitsIn = (flow: FlowDraft) => (id: string) => {
  const node = flow.nodes.find((item) => item.id === id);
  const ids = node ? nodeExits(node) : [];
  return { ids, hasRows: node?.type === "buttons" || ids.length > 1 };
};

function draw(flow: FlowDraft, dir: "ltr" | "rtl") {
  const boxes = spaceOut(
    flow.nodes.map((node) => {
      const { ids, hasRows } = exitsIn(flow)(node.id);
      return {
        id: node.id,
        x: mirrorX(node.position.x, dir),
        y: node.position.y,
        height: estimateHeight(hasRows ? ids.length : 0, true),
      };
    }),
    flow.edges,
  );
  const end = dir === "rtl" ? "left" : "right";
  return { boxes, wires: routeWires(boxes, flow.edges, exitsIn(flow), end) };
}

const at = (boxes: FlowBox[], id: string) => {
  const box = boxes.find((item) => item.id === id);
  if (!box) throw new Error(`No box ${id}`);
  return box;
};

/** Cards a wire runs under, or closer to than `room`. */
function covered(boxes: FlowBox[], wires: FlowWire[], room = 0): string[] {
  return wires.flatMap((wire) =>
    wire.points.slice(1).flatMap((to, i) => {
      const from = wire.points[i] ?? to;
      return boxes
        .filter(
          (box) =>
            Math.max(from.x, to.x) > box.x - room &&
            Math.min(from.x, to.x) < box.x + FLOW_NODE_WIDTH + room &&
            Math.max(from.y, to.y) > box.y &&
            Math.min(from.y, to.y) < box.y + box.height,
        )
        .map((box) => `${wire.id} under ${box.id}`);
    }),
  );
}

/** Whether a value lies between two others, on neither of them. */
const isInside = (value: number, a: number, b: number) =>
  value > Math.min(a, b) && value < Math.max(a, b);

/** Places where two wires to different cards run through each other. */
function crossings(flow: FlowDraft, wires: FlowWire[]): string[] {
  const pieces = wires.flatMap((wire) =>
    wire.points.slice(1).map((to, i) => ({
      id: wire.id,
      target: flow.edges.find((edge) => edge.id === wire.id)?.target,
      from: wire.points[i] ?? to,
      to,
    })),
  );
  return pieces
    .filter(({ from, to }) => from.x === to.x)
    .flatMap((down) =>
      pieces
        .filter(
          (flat) =>
            flat.from.y === flat.to.y &&
            flat.target !== down.target &&
            isInside(down.from.x, flat.from.x, flat.to.x) &&
            isInside(flat.from.y, down.from.y, down.to.y),
        )
        .map((flat) => `${down.id} over ${flat.id}`),
    );
}

/** A menu whose answers sit close under it, as people drew them before. */
const TIGHT: FlowDraft = {
  name: "FAQ",
  enabled: true,
  trigger: { type: "conversation_start" },
  nodes: [
    { id: "s", type: "start", position: { x: 0, y: 0 }, data: {} },
    {
      id: "m",
      type: "buttons",
      position: { x: 0, y: 120 },
      data: {
        text: "Hi",
        buttons: ["b1", "b2", "b3"].map((id) => ({ id, label: id })),
      },
    },
    { id: "a", type: "end", position: { x: -260, y: 300 }, data: {} },
    {
      id: "b",
      type: "http",
      position: { x: 0, y: 300 },
      data: { toolId: null },
    },
    { id: "h", type: "handoff", position: { x: 260, y: 300 }, data: {} },
    { id: "z", type: "end", position: { x: 0, y: 460 }, data: {} },
  ],
  edges: [
    { id: "e0", source: "s", sourceHandle: "next", target: "m" },
    { id: "e1", source: "m", sourceHandle: "b1", target: "a" },
    { id: "e2", source: "m", sourceHandle: "b2", target: "b" },
    { id: "e3", source: "m", sourceHandle: "b3", target: "h" },
    { id: "e4", source: "b", sourceHandle: "success", target: "z" },
    { id: "e5", source: "b", sourceHandle: "failure", target: "m" },
  ],
};

const FLOWS = [
  ["tight", TIGHT] as const,
  ...FLOW_TEMPLATES.map((kind) => [kind, flowTemplate(kind, TEXTS)] as const),
];

describe("spaceOut", () => {
  it("leaves 64 px under a card, whatever its height", () => {
    const { boxes } = draw(TIGHT, "ltr");
    const menu = at(boxes, "m");
    for (const id of ["a", "b", "h"]) {
      expect(at(boxes, id).y).toBe(menu.y + menu.height + 64);
    }
    const action = at(boxes, "b");
    expect(at(boxes, "z").y).toBe(action.y + action.height + 64);
  });

  it("keeps cards that already have room, and its own result", () => {
    const roomy = [
      { id: "s", x: 0, y: 0, height: 40 },
      { id: "e", x: 0, y: 300, height: 40 },
    ];
    expect(spaceOut(roomy, [])).toEqual(roomy);
    const { boxes } = draw(TIGHT, "ltr");
    expect(spaceOut(boxes, TIGHT.edges)).toEqual(boxes);
  });

  it("lets a step stand beside the one that leads to it", () => {
    const beside = [
      { id: "s", x: 0, y: 0, height: 200 },
      { id: "e", x: 300, y: 40, height: 40 },
    ];
    const edge = { id: "x", source: "s", sourceHandle: "next", target: "e" };
    expect(spaceOut(beside, [edge])).toEqual(beside);
  });
});

describe("routeWires", () => {
  it.each(FLOWS)("runs under no card and draws every wire: %s", (_, flow) => {
    for (const dir of ["ltr", "rtl"] as const) {
      const { boxes, wires } = draw(flow, dir);
      expect(wires).toHaveLength(flow.edges.length);
      expect(covered(boxes, wires)).toEqual([]);
    }
  });

  it("keeps clear of the card beside it, and of its own exits", () => {
    for (const dir of ["ltr", "rtl"] as const) {
      const { boxes, wires } = draw(TIGHT, dir);
      // Only the way out of its own card is closer.
      const inner = wires.map((wire) => ({
        ...wire,
        points: wire.points.slice(1),
      }));
      expect(covered(boxes, inner, 8)).toEqual([]);
    }
  });

  it("leaves on the side of the target, in both directions", () => {
    const sides = (dir: "ltr" | "rtl") =>
      Object.fromEntries(
        draw(TIGHT, dir).wires.map((wire) => [wire.id, wire.side]),
      );
    expect(sides("ltr")).toMatchObject({
      e0: "bottom",
      e1: "left",
      e3: "right",
    });
    expect(sides("rtl")).toMatchObject({ e1: "right", e3: "left" });
  });

  it.each(FLOWS)("lets no wire run through another: %s", (_, drawn) => {
    // A way back up to the menu has no free way round: it may cross one.
    const flow = {
      ...drawn,
      edges: drawn.edges.filter((edge) => edge.id !== "e5"),
    };
    for (const dir of ["ltr", "rtl"] as const) {
      expect(crossings(flow, draw(flow, dir).wires)).toEqual([]);
    }
  });

  it("joins wires that go to one card into one line", () => {
    for (const dir of ["ltr", "rtl"] as const) {
      const flow = flowTemplate("booking", TEXTS);
      const { wires } = draw(flow, dir);
      const person = flow.nodes.find((node) => node.type === "handoff");
      const lanes = flow.edges
        .filter((edge) => edge.target === person?.id)
        .map((edge) => wires.find((w) => w.id === edge.id)?.points[1]?.x);
      expect(lanes).toHaveLength(3);
      expect(new Set(lanes).size).toBe(1);
    }
  });

  it("ends at the top of the target", () => {
    const { boxes, wires } = draw(TIGHT, "ltr");
    const end = wires.find((wire) => wire.id === "e3")?.points.at(-1);
    const box = at(boxes, "h");
    expect(end).toEqual({ x: box.x + FLOW_NODE_WIDTH / 2, y: box.y });
  });

  it("stays quick on the largest flow", () => {
    let flow = newFlowDraft("Long", makeFlowId);
    let last = flow.nodes[0]?.id ?? "";
    for (let i = 0; i < 39; i += 1) {
      const added = addFlowNode(
        flow,
        i % 3 ? "message" : "condition",
        makeFlowId,
        last,
      );
      flow = added.flow;
      last = added.nodeId;
    }
    const start = performance.now();
    const { boxes, wires } = draw(flow, "ltr");
    expect(performance.now() - start).toBeLessThan(2000);
    expect(covered(boxes, wires)).toEqual([]);
  });
});

it("draws a wire with round corners", () => {
  expect(
    wirePath([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
    ]),
  ).toBe("M 0 0 L 92 0 Q 100 0 100 8 L 100 50");
});
