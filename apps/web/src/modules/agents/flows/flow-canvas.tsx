"use client";

import "@xyflow/react/dist/style.css";
import {
  Background,
  BaseEdge,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
} from "@xyflow/react";
import { useEffect, useMemo, useState } from "react";

import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import {
  estimateHeight,
  FLOW_EXIT_HEIGHT,
  routeWires,
  spaceOut,
  wirePath,
} from "./flow-layout";
import { FLOW_STEP_ICONS } from "./flow-step-icons";
import { FLOW_NEXT, FLOW_NODE_WIDTH, mirrorX } from "./flows";

import type { FlowSide } from "./flow-layout";
import type { FlowDraft, FlowNode, FlowNodeType, FlowPosition } from "./flows";
import type {
  AriaLabelConfig,
  Connection,
  Edge,
  EdgeProps,
  Node,
  NodeProps,
  OnEdgesChange,
  OnNodesChange,
  ReactFlowInstance,
} from "@xyflow/react";

type Dir = "ltr" | "rtl";

export interface FlowCanvasExit {
  id: string;
  label: string;
}

/** What a step shows on the canvas, in the dashboard's language. */
export interface FlowCanvasStep {
  title: string;
  summary: string;
  exits: FlowCanvasExit[];
}

export interface FlowCanvasProps {
  flow: FlowDraft;
  dir: Dir;
  label: string;
  /** Said at an exit that leads nowhere. */
  endLabel: string;
  describedBy: string;
  selectedId: string | null;
  className?: string;
  problemIds: ReadonlySet<string>;
  readOnly: boolean;
  ariaLabels: Partial<AriaLabelConfig>;
  describe: (node: FlowNode) => FlowCanvasStep;
  onSelect: (nodeId: string | null) => void;
  /** Where every step now stands, once a move is over. */
  onMove: (positions: ReadonlyMap<string, FlowPosition>) => void;
  onRemove: (nodeId: string) => void;
  onConnect: (source: string, exit: string, target: string) => void;
  onDisconnect: (edgeId: string) => void;
}

interface StepData extends Record<string, unknown> {
  type: FlowNodeType;
  step: FlowCanvasStep;
  endLabel: string;
  dir: Dir;
  hasProblem: boolean;
  /** The side each connected exit's wire leaves from. */
  sides: ReadonlyMap<string, FlowSide>;
}

type StepNode = Node<StepData, "step">;
type WireEdge = Edge<{ path: string }, "wire">;

const NODE_TYPES = { step: StepCard };
const EDGE_TYPES = { wire: Wire };
const DELETE_KEYS = ["Backspace", "Delete"];

/**
 * The flow drawn with React Flow (issue #494). The graph is stored left to
 * right; in Arabic it is mirrored (positions and exit handles) so it reads
 * from the right, while the canvas itself keeps React Flow's LTR
 * coordinates. Every change goes back to the editor's draft. Cards are
 * drawn clear of each other and wires around them (see flow-layout.ts).
 */
export default function FlowCanvas({
  flow,
  dir,
  label,
  endLabel,
  describedBy,
  selectedId,
  className,
  problemIds,
  readOnly,
  ariaLabels,
  describe,
  onSelect,
  onMove,
  onRemove,
  onConnect,
  onDisconnect,
}: FlowCanvasProps) {
  // React Flow hides nodes it has not measured: keep what it measured.
  const [measured, setMeasured] = useState<
    Record<string, { width?: number; height?: number }>
  >({});
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [canvas, setCanvas] = useState<ReactFlowInstance<
    StepNode,
    WireEdge
  > | null>(null);
  // Kept here until the drop, so one move is one change to undo.
  const [dragged, setDragged] = useState<ReadonlyMap<string, FlowPosition>>(
    new Map(),
  );

  const steps = useMemo(
    () => new Map(flow.nodes.map((node) => [node.id, describe(node)])),
    [flow.nodes, describe],
  );
  const placed = useMemo(
    () =>
      spaceOut(
        flow.nodes.map((node) => {
          const step = steps.get(node.id);
          const isLoose = !flow.edges.some((edge) => edge.source === node.id);
          const rows =
            step && (!isSingle(step) || isLoose) ? step.exits.length : 0;
          return {
            id: node.id,
            x: mirrorX(node.position.x, dir),
            y: node.position.y,
            height:
              measured[node.id]?.height ??
              estimateHeight(rows, !!step?.summary),
          };
        }),
        flow.edges,
      ),
    [flow.nodes, flow.edges, steps, dir, measured],
  );
  const boxes = useMemo(
    () => placed.map((box) => ({ ...box, ...dragged.get(box.id) })),
    [placed, dragged],
  );
  const wires = useMemo(
    () =>
      routeWires(
        boxes,
        flow.edges,
        (nodeId) => {
          const step = steps.get(nodeId);
          return {
            ids: step?.exits.map((exit) => exit.id) ?? [],
            hasRows: !!step && !isSingle(step),
          };
        },
        dir === "rtl" ? "left" : "right",
      ),
    [boxes, flow.edges, steps, dir],
  );

  const nodes = useMemo<StepNode[]>(() => {
    const spots = new Map(boxes.map(({ id, x, y }) => [id, { x, y }]));
    return flow.nodes.map((node) => ({
      id: node.id,
      type: "step",
      position: spots.get(node.id) ?? node.position,
      data: {
        type: node.type,
        step: steps.get(node.id) ?? describe(node),
        endLabel,
        dir,
        hasProblem: problemIds.has(node.id),
        sides: new Map(
          wires
            .filter((wire) => wire.source === node.id)
            .map((wire) => [wire.exit, wire.side]),
        ),
      },
      // Delete removes all that is selected: a chosen wire goes alone.
      selected: node.id === selectedId && !selectedEdge,
      dragging: dragged.has(node.id),
      deletable: !readOnly && node.type !== "start",
      measured: measured[node.id],
      width: FLOW_NODE_WIDTH,
    }));
  }, [
    flow.nodes,
    boxes,
    wires,
    steps,
    endLabel,
    dir,
    describe,
    problemIds,
    selectedId,
    selectedEdge,
    dragged,
    readOnly,
    measured,
  ]);

  const edges = useMemo<WireEdge[]>(() => {
    const paths = new Map(
      wires.map((wire) => [wire.id, wirePath(wire.points)]),
    );
    return flow.edges.map((edge) => ({
      id: edge.id,
      type: "wire",
      source: edge.source,
      sourceHandle: edge.sourceHandle,
      target: edge.target,
      targetHandle: "in",
      data: { path: paths.get(edge.id) ?? "" },
      selected: edge.id === selectedEdge,
      deletable: !readOnly,
      markerEnd: { type: MarkerType.ArrowClosed },
    }));
  }, [flow.edges, wires, selectedEdge, readOnly]);

  // The first fit used guessed heights: fit once more with the real ones.
  const isMeasured = flow.nodes.every((node) => measured[node.id]);
  const [isFitted, setIsFitted] = useState(false);
  useEffect(() => {
    if (!canvas || !isMeasured || isFitted) return;
    const frame = requestAnimationFrame(() => {
      void canvas.fitView({ maxZoom: 1 });
      setIsFitted(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, isMeasured, isFitted]);

  const handleNodesChange: OnNodesChange<StepNode> = (changes) => {
    const moves = new Map(dragged);
    let isDropped = false;
    for (const change of changes.toArray()) {
      if (change.type === "dimensions" && change.dimensions) {
        const size = change.dimensions;
        setMeasured((current) => ({ ...current, [change.id]: size }));
      } else if (change.type === "position" && change.position) {
        moves.set(change.id, change.position);
        if (!change.dragging) isDropped = true;
      } else if (change.type === "select") {
        if (change.selected) {
          setSelectedEdge(null);
          onSelect(change.id);
        } else if (change.id === selectedId) onSelect(null);
      } else if (change.type === "remove") {
        onRemove(change.id);
      }
    }
    if (isDropped) {
      setDragged(new Map());
      // Every step, so the others stay where they are seen now.
      onMove(
        new Map(
          placed.map((box) => {
            const { x, y } = moves.get(box.id) ?? box;
            return [box.id, { x: mirrorX(x, dir), y }];
          }),
        ),
      );
    } else if (moves.size > 0) {
      setDragged(moves);
    }
  };

  const handleEdgesChange: OnEdgesChange<WireEdge> = (changes) => {
    for (const change of changes.toArray()) {
      if (change.type === "select") {
        setSelectedEdge((current) =>
          change.selected ? change.id : current === change.id ? null : current,
        );
      } else if (change.type === "remove") {
        setSelectedEdge(null);
        onDisconnect(change.id);
      }
    }
  };

  const handleConnect = (connection: Connection) => {
    onConnect(
      connection.source,
      connection.sourceHandle ?? FLOW_NEXT,
      connection.target,
    );
  };

  const isValidConnection = (connection: Connection | WireEdge) => {
    const target = flow.nodes.find((node) => node.id === connection.target);
    return (
      !!target &&
      target.type !== "start" &&
      connection.source !== connection.target
    );
  };

  return (
    // Coordinates stay LTR; each step lays out in the page's direction.
    <div
      dir="ltr"
      role="group"
      aria-label={label}
      aria-describedby={describedBy}
      className={cn("w-full overflow-hidden", className)}
    >
      <ReactFlow<StepNode, WireEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onInit={setCanvas}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        onPaneClick={() => {
          setSelectedEdge(null);
          onSelect(null);
        }}
        isValidConnection={isValidConnection}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        deleteKeyCode={readOnly ? null : DELETE_KEYS}
        ariaLabelConfig={ariaLabels}
        fitView
        fitViewOptions={{ maxZoom: 1 }}
        minZoom={0.3}
      >
        <Background />
        <Controls
          position={dir === "rtl" ? "bottom-right" : "bottom-left"}
          showInteractive={false}
          // Clear of the credit line under it, so each button can be hit.
          className="mb-7!"
        />
      </ReactFlow>
    </div>
  );
}

/** A single way on leaves from the foot of the card, without a name. */
function isSingle(step: FlowCanvasStep): boolean {
  return step.exits.length === 1 && step.exits[0]?.id === FLOW_NEXT;
}

function Wire({ id, data, markerEnd }: EdgeProps<WireEdge>) {
  return <BaseEdge id={id} path={data?.path ?? ""} markerEnd={markerEnd} />;
}

/** One step: its kind, a summary and a handle per exit. */
function StepCard({ data, selected }: NodeProps<StepNode>) {
  const { type, step, endLabel, dir, hasProblem, sides } = data;
  const Icon = FLOW_STEP_ICONS[type];
  // A free exit sits on the inline end: right in English, left in Arabic.
  const end = dir === "rtl" ? "left" : "right";
  return (
    <div
      dir={dir}
      style={{ width: FLOW_NODE_WIDTH }}
      className={cn(
        "bg-card text-card-foreground rounded-lg border text-start",
        selected && "ring-primary ring-2",
        hasProblem && "border-destructive",
      )}
    >
      {type !== "start" && (
        <Handle type="target" position={Position.Top} id="in" />
      )}
      <div className="flex items-center gap-2 px-3 py-2 text-sm font-medium">
        <Icon aria-hidden className="text-muted-foreground size-4 shrink-0" />
        <span className="min-w-0 truncate">{step.title}</span>
        {hasProblem && (
          <Icons.TriangleAlert
            aria-hidden
            className="text-destructive ms-auto size-4 shrink-0"
          />
        )}
      </div>
      {step.summary && (
        <p className="text-muted-foreground line-clamp-3 border-t px-3 py-2 text-[0.8125rem] break-words">
          <bdi dir="auto">{step.summary}</bdi>
        </p>
      )}
      {isSingle(step) ? (
        <>
          {sides.has(FLOW_NEXT) ? null : (
            <div
              style={{ height: FLOW_EXIT_HEIGHT }}
              className="text-muted-foreground flex items-center border-t px-3 text-[0.8125rem]"
            >
              {endLabel}
            </div>
          )}
          <Handle type="source" position={Position.Bottom} id={FLOW_NEXT} />
        </>
      ) : (
        step.exits.map((exit) => (
          <div
            key={exit.id}
            style={{ height: FLOW_EXIT_HEIGHT }}
            className="relative flex items-center justify-between gap-3 border-t px-3 text-[0.8125rem]"
          >
            <bdi className="min-w-0 truncate font-medium">{exit.label}</bdi>
            {sides.has(exit.id) ? null : (
              <span className="text-muted-foreground shrink-0">{endLabel}</span>
            )}
            <Handle
              type="source"
              position={
                (sides.get(exit.id) ?? end) === "left"
                  ? Position.Left
                  : Position.Right
              }
              id={exit.id}
            />
          </div>
        ))
      )}
    </div>
  );
}
