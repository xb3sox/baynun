import { FLOW_NODE_WIDTH } from "./flows";

import type { FlowDraft, FlowPosition } from "./flows";

/**
 * How the map is drawn: cards kept apart by their real heights, and wires
 * that go around cards. Only for the eye: the saved positions change when a
 * person moves a step, never by opening a flow.
 */

/** Height of one exit's row at the foot of a card. */
export const FLOW_EXIT_HEIGHT = 32;
const HEADER_HEIGHT = 40;
/** Room between two rows of cards, enough for four wires side by side. */
const ROW_SPACE = 64;
const COLUMN_SPACE = 16;
/** A target this much lower was meant for a later row. */
const NEXT_ROW = 100;

/** How far from a card a wire runs, and the second lane beside it. */
const LANES = [16, 28] as const;
/** Room between a wire and a card, less only where cards stand closer. */
const CLEARANCES = [8, 3] as const;
const BEND_COST = 40;
const CROSS_COST = 60;
/** Per pixel two wires with different ends would share. */
const SHARE_COST = 8;
const CORNER = 8;

export interface FlowBox extends FlowPosition {
  id: string;
  height: number;
}

export type FlowSide = "left" | "right" | "bottom";

export interface FlowWire {
  id: string;
  source: string;
  exit: string;
  side: FlowSide;
  points: FlowPosition[];
}

/** Until the browser has measured a card. */
export function estimateHeight(exits: number, hasSummary: boolean): number {
  return HEADER_HEIGHT + (hasSummary ? 38 : 0) + exits * FLOW_EXIT_HEIGHT;
}

/**
 * The steps from top to bottom, each pushed down until it clears the cards
 * above it and the steps that lead to it. Running it on its own result
 * changes nothing.
 */
export function spaceOut(
  nodes: readonly FlowBox[],
  edges: FlowDraft["edges"],
): FlowBox[] {
  const placed: { box: FlowBox; savedY: number }[] = [];
  for (const node of nodes.toSorted((a, b) => a.y - b.y)) {
    let y = node.y;
    for (const { box, savedY } of placed) {
      const isSameColumn =
        Math.abs(box.x - node.x) < FLOW_NODE_WIDTH + COLUMN_SPACE;
      const isNext =
        node.y - savedY >= NEXT_ROW &&
        edges.some((e) => e.source === box.id && e.target === node.id);
      if (isSameColumn || isNext) {
        y = Math.max(y, box.y + box.height + ROW_SPACE);
      }
    }
    placed.push({ box: { ...node, y }, savedY: node.y });
  }
  return placed.map(({ box }) => box);
}

interface Segment {
  from: FlowPosition;
  to: FlowPosition;
  target: string;
}

/** One wire per edge, around every card and apart from the other wires. */
export function routeWires(
  boxes: readonly FlowBox[],
  edges: FlowDraft["edges"],
  /** The step's exits in order; one row each when `hasRows`. */
  exitsOf: (nodeId: string) => { ids: string[]; hasRows: boolean },
  end: "left" | "right",
): FlowWire[] {
  const byId = new Map(boxes.map((box) => [box.id, box]));
  const drawn = new Map<string, DrawnWire>();
  const route = (edge: FlowDraft["edges"][number], used: Segment[]) => {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    const { ids, hasRows } = exitsOf(edge.source);
    const index = ids.indexOf(edge.sourceHandle);
    if (!source || !target || index < 0) return;

    const middle = source.x + FLOW_NODE_WIDTH / 2;
    const foot = source.y + source.height;
    const rowY = foot - 1 - (ids.length - index - 0.5) * FLOW_EXIT_HEIGHT;
    const right = source.x + FLOW_NODE_WIDTH;
    const starts: [Start, ...Start[]] = hasRows
      ? [
          {
            side: "left",
            port: { x: source.x, y: rowY },
            out: { x: source.x - roomBeside(source, "left", boxes), y: rowY },
            cost: end === "left" ? 0 : 10,
          },
          {
            side: "right",
            port: { x: right, y: rowY },
            out: { x: right + roomBeside(source, "right", boxes), y: rowY },
            cost: end === "right" ? 0 : 10,
          },
        ]
      : [
          {
            side: "bottom",
            port: { x: middle, y: foot },
            out: { x: middle, y: foot + LANES[0] },
            cost: 0,
          },
        ];
    const top = { x: target.x + FLOW_NODE_WIDTH / 2, y: target.y };
    const above = { x: top.x, y: top.y - LANES[0] };
    // Boxed in on every side, which takes cards moved by hand: a plain line.
    const [first] = starts;
    let start = first;
    let path = [first.out, { x: first.out.x, y: above.y }, above];
    for (const clearance of CLEARANCES) {
      const found = findPath(
        starts,
        above,
        boxes,
        used,
        edge.target,
        clearance,
      );
      if (!found) continue;
      ({ start, path } = found);
      break;
    }
    const points = withoutStraights([start.port, ...path, top]);
    drawn.set(edge.id, {
      wire: {
        id: edge.id,
        source: edge.source,
        exit: edge.sourceHandle,
        side: start.side,
        points,
      },
      segments: points.flatMap((to, i) => {
        const from = points[i - 1];
        return from ? [{ from, to, target: edge.target }] : [];
      }),
    });
  };
  const othersOf = (id: string) =>
    [...drawn].flatMap(([key, { segments }]) => (key === id ? [] : segments));

  for (const edge of edges) route(edge, othersOf(edge.id));
  // A wire knew only those before it: one that meets a later one tries again.
  for (const edge of edges) {
    const others = othersOf(edge.id);
    const isClear = drawn
      .get(edge.id)
      ?.segments.every(({ from, to }) =>
        others.every(
          (other) =>
            other.target === edge.target || clash(other, from, to) === 0,
        ),
      );
    if (isClear === false) route(edge, others);
  }
  return edges.flatMap((edge) => drawn.get(edge.id)?.wire ?? []);
}

interface DrawnWire {
  wire: FlowWire;
  segments: Segment[];
}

/** The wire as an SVG path with round corners. */
export function wirePath(points: readonly FlowPosition[]): string {
  return points
    .map((point, i) => {
      const before = points[i - 1];
      const after = points[i + 1];
      if (!before) return `M ${point.x} ${point.y}`;
      if (!after) return `L ${point.x} ${point.y}`;
      const a = towards(point, before);
      const b = towards(point, after);
      return `L ${a.x} ${a.y} Q ${point.x} ${point.y} ${b.x} ${b.y}`;
    })
    .join(" ");
}

function towards(from: FlowPosition, to: FlowPosition): FlowPosition {
  const length = Math.abs(to.x - from.x) + Math.abs(to.y - from.y);
  const step = Math.min(CORNER, length / 2);
  return {
    x: from.x + Math.sign(to.x - from.x) * step,
    y: from.y + Math.sign(to.y - from.y) * step,
  };
}

interface Start {
  side: FlowSide;
  port: FlowPosition;
  /** Where the wire is free of its own card. */
  out: FlowPosition;
  cost: number;
}

interface Visit {
  xi: number;
  yi: number;
  isDown: boolean;
  cost: number;
  start: Start;
  previous: Visit | null;
}

/** The cheapest way over the lanes beside the cards (Dijkstra). */
function findPath(
  starts: readonly Start[],
  goal: FlowPosition,
  boxes: readonly FlowBox[],
  used: readonly Segment[],
  target: string,
  clearance: number,
): { start: Start; path: FlowPosition[] } | null {
  const xs = lanes([
    goal.x,
    ...starts.map((start) => start.out.x),
    ...boxes.flatMap((box) =>
      LANES.flatMap((lane) => [box.x - lane, box.x + FLOW_NODE_WIDTH + lane]),
    ),
    ...gaps(boxes),
  ]);
  const ys = lanes([
    goal.y,
    ...starts.map((start) => start.out.y),
    ...boxes.flatMap((box) =>
      LANES.flatMap((lane) => [box.y - lane, box.y + box.height + lane]),
    ),
  ]);
  const goalX = xs.indexOf(goal.x);
  const goalY = ys.indexOf(goal.y);
  const others = used.filter((segment) => segment.target !== target);
  const friends = used.filter((segment) => segment.target === target);
  const done = new Set<number>();
  const open = createHeap();
  for (const start of starts) {
    open.push({
      xi: xs.indexOf(start.out.x),
      yi: ys.indexOf(start.out.y),
      isDown: start.side === "bottom",
      cost: start.cost,
      start,
      previous: null,
    });
  }
  for (let visit = open.pop(); visit; visit = open.pop()) {
    const { xi, yi, isDown } = visit;
    const key = (yi * xs.length + xi) * 2 + Number(isDown);
    if (done.has(key)) continue;
    done.add(key);
    const from = { x: xs[xi] ?? 0, y: ys[yi] ?? 0 };
    if (xi === goalX && yi === goalY) {
      const path: FlowPosition[] = [];
      for (let step: Visit | null = visit; step; step = step.previous) {
        path.unshift({ x: xs[step.xi] ?? 0, y: ys[step.yi] ?? 0 });
      }
      return { start: visit.start, path };
    }
    for (const [dx, dy] of STEPS) {
      const x = xs[xi + dx];
      const y = ys[yi + dy];
      if (x === undefined || y === undefined) continue;
      const to = { x, y };
      if (boxes.some((box) => isThrough(box, from, to, clearance))) continue;
      const goesDown = dy !== 0;
      const length = Math.abs(x - from.x) + Math.abs(y - from.y);
      // Wires to one card join into one line where they can.
      const joins = friends.some((friend) => isOn(friend, from, to));
      let cost = visit.cost + (joins ? length / 2 : length);
      if (goesDown !== isDown) cost += BEND_COST;
      // The last piece goes down into the card.
      if (!goesDown && xi + dx === goalX && yi === goalY) cost += BEND_COST;
      for (const other of others) cost += clash(other, from, to);
      open.push({
        xi: xi + dx,
        yi: yi + dy,
        isDown: goesDown,
        cost,
        start: visit.start,
        previous: visit,
      });
    }
  }
  return null;
}

const STEPS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

function lanes(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

/** The middle between cards that stand close beside each other. */
function gaps(boxes: readonly FlowBox[]): number[] {
  return boxes.flatMap((box) => {
    const right = box.x + FLOW_NODE_WIDTH;
    return boxes
      .filter((other) => other.x > right && other.x - right < 2 * LANES[0])
      .map((other) => (right + other.x) / 2);
  });
}

/** How far a wire can go out before it turns: half way to a close card. */
function roomBeside(
  box: FlowBox,
  side: "left" | "right",
  boxes: readonly FlowBox[],
): number {
  const between = boxes
    .filter((o) => o.y < box.y + box.height && box.y < o.y + o.height)
    .map((o) => (side === "left" ? box.x - o.x : o.x - box.x) - FLOW_NODE_WIDTH)
    .filter((space) => space > 0);
  return Math.min(LANES[0], ...between.map((space) => space / 2));
}

function isThrough(
  box: FlowBox,
  a: FlowPosition,
  b: FlowPosition,
  clearance: number,
): boolean {
  return (
    Math.max(a.x, b.x) > box.x - clearance &&
    Math.min(a.x, b.x) < box.x + FLOW_NODE_WIDTH + clearance &&
    Math.max(a.y, b.y) > box.y - clearance &&
    Math.min(a.y, b.y) < box.y + box.height + clearance
  );
}

/** Whether a piece lies exactly on another wire. */
function isOn(other: Segment, a: FlowPosition, b: FlowPosition): boolean {
  const holds = (p: FlowPosition) =>
    p.x >= Math.min(other.from.x, other.to.x) &&
    p.x <= Math.max(other.from.x, other.to.x) &&
    p.y >= Math.min(other.from.y, other.to.y) &&
    p.y <= Math.max(other.from.y, other.to.y);
  return holds(a) && holds(b);
}

/** What it costs to cross another wire, or to lie on it. */
function clash(other: Segment, a: FlowPosition, b: FlowPosition): number {
  const isDown = a.x === b.x;
  const otherIsDown = other.from.x === other.to.x;
  const across = isDown ? "x" : "y";
  const along = isDown ? "y" : "x";
  if (isDown === otherIsDown) {
    if (Math.abs(other.from[across] - a[across]) >= CORNER) return 0;
    const shared =
      Math.min(
        Math.max(a[along], b[along]),
        Math.max(other.from[along], other.to[along]),
      ) -
      Math.max(
        Math.min(a[along], b[along]),
        Math.min(other.from[along], other.to[along]),
      );
    return Math.max(shared, 0) * SHARE_COST;
  }
  return isBetween(other.from[along], a[along], b[along]) &&
    isBetween(a[across], other.from[across], other.to[across])
    ? CROSS_COST
    : 0;
}

/** Half open, so a crossing on a lane counts once. */
function isBetween(value: number, from: number, to: number): boolean {
  return value >= Math.min(from, to) && value < Math.max(from, to);
}

/** Only the ends and the corners. */
function withoutStraights(points: readonly FlowPosition[]): FlowPosition[] {
  const kept: FlowPosition[] = [];
  for (const point of points) {
    const last = kept.at(-1);
    const before = kept.at(-2);
    if (last && last.x === point.x && last.y === point.y) continue;
    if (
      last &&
      before &&
      ((before.x === last.x && last.x === point.x) ||
        (before.y === last.y && last.y === point.y))
    ) {
      kept.pop();
    }
    kept.push(point);
  }
  return kept;
}

/** The cheapest visit first. */
function createHeap() {
  const items: Visit[] = [];
  const costAt = (i: number) => items[i]?.cost ?? Number.POSITIVE_INFINITY;
  const swap = (a: number, b: number) => {
    const [x, y] = [items[a], items[b]];
    if (x && y) [items[a], items[b]] = [y, x];
  };
  return {
    push(visit: Visit) {
      items.push(visit);
      let i = items.length - 1;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (costAt(parent) <= costAt(i)) return;
        swap(i, parent);
        i = parent;
      }
    },
    pop(): Visit | undefined {
      const first = items[0];
      const last = items.pop();
      if (!first || !last || items.length === 0) return first;
      items[0] = last;
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        const child = costAt(left + 1) < costAt(left) ? left + 1 : left;
        if (costAt(child) >= costAt(i)) return first;
        swap(i, child);
        i = child;
      }
    },
  };
}
