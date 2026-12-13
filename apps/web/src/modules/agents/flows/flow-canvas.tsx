"use client";

import "@xyflow/react/dist/style.css";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
} from "@xyflow/react";
import { useMemo, useState } from "react";

import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { FLOW_NEXT, FLOW_NODE_WIDTH, mirrorX } from "./flows";

import type { FlowDraft, FlowNode, FlowNodeType, FlowPosition } from "./flows";
import type {
  AriaLabelConfig,
  Connection,
  Edge,
  Node,
  NodeProps,
  OnEdgesChange,
  OnNodesChange,
} from "@xyflow/react";
import type { ComponentType, SVGProps } from "react";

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
  describedBy: string;
  selectedId: string | null;
  problemIds: ReadonlySet<string>;
  readOnly: boolean;
  ariaLabels: Partial<AriaLabelConfig>;
  describe: (node: FlowNode) => FlowCanvasStep;
  onSelect: (nodeId: string | null) => void;
  onMove: (nodeId: string, position: FlowPosition) => void;
  onRemove: (nodeId: string) => void;
  onConnect: (source: string, exit: string, target: string) => void;
  onDisconnect: (edgeId: string) => void;
}

interface StepData extends Record<string, unknown> {
  type: FlowNodeType;
  step: FlowCanvasStep;
  dir: Dir;
  hasProblem: boolean;
}

type StepNode = Node<StepData, "step">;

const ICONS: Record<FlowNodeType, ComponentType<SVGProps<SVGSVGElement>>> = {
  start: Icons.LogIn,
  message: Icons.MessageCircle,
  buttons: Icons.Menu,
  question: Icons.MessageCircleQuestion,
  condition: Icons.Filter,
  http: Icons.Webhook,
  handoff: Icons.Headset,
  ai: Icons.Bot,
  end: Icons.CircleCheck,
};

const NODE_TYPES = { step: StepCard };
const DELETE_KEYS = ["Backspace", "Delete"];

/**
 * The flow drawn with React Flow (issue #494). The graph is stored left to
 * right; in Arabic it is mirrored (positions and exit handles) so it reads
 * from the right, while the canvas itself keeps React Flow's LTR
 * coordinates. Every change goes back to the editor's draft.
 */
export default function FlowCanvas({
  flow,
  dir,
  label,
  describedBy,
  selectedId,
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

  const nodes = useMemo<StepNode[]>(
    () =>
      flow.nodes.map((node) => ({
        id: node.id,
        type: "step",
        position: { x: mirrorX(node.position.x, dir), y: node.position.y },
        data: {
          type: node.type,
          step: describe(node),
          dir,
          hasProblem: problemIds.has(node.id),
        },
        selected: node.id === selectedId,
        deletable: !readOnly && node.type !== "start",
        measured: measured[node.id],
        width: FLOW_NODE_WIDTH,
      })),
    [flow.nodes, dir, describe, problemIds, selectedId, readOnly, measured],
  );

  const edges = useMemo<Edge[]>(
    () =>
      flow.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        sourceHandle: edge.sourceHandle,
        target: edge.target,
        targetHandle: "in",
        selected: edge.id === selectedEdge,
        deletable: !readOnly,
        markerEnd: { type: MarkerType.ArrowClosed },
      })),
    [flow.edges, selectedEdge, readOnly],
  );

  const handleNodesChange: OnNodesChange<StepNode> = (changes) => {
    for (const change of changes.toArray()) {
      if (change.type === "dimensions" && change.dimensions) {
        const size = change.dimensions;
        setMeasured((current) => ({ ...current, [change.id]: size }));
      } else if (change.type === "position" && change.position) {
        onMove(change.id, {
          x: mirrorX(change.position.x, dir),
          y: change.position.y,
        });
      } else if (change.type === "select") {
        if (change.selected) onSelect(change.id);
        else if (change.id === selectedId) onSelect(null);
      } else if (change.type === "remove") {
        onRemove(change.id);
      }
    }
  };

  const handleEdgesChange: OnEdgesChange = (changes) => {
    for (const change of changes.toArray()) {
      if (change.type === "select") {
        setSelectedEdge((current) =>
          change.selected ? change.id : current === change.id ? null : current,
        );
      } else if (change.type === "remove") {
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

  const isValidConnection = (connection: Connection | Edge) => {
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
      className="bg-muted/30 h-[34rem] w-full overflow-hidden rounded-lg border"
    >
      <ReactFlow<StepNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        onPaneClick={() => onSelect(null)}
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
        />
      </ReactFlow>
    </div>
  );
}

/** One step: its kind, a summary and a handle per exit. */
function StepCard({ data, selected }: NodeProps<StepNode>) {
  const { type, step, dir, hasProblem } = data;
  const Icon = ICONS[type];
  // Exits sit on the inline end: the right in English, the left in Arabic.
  const exitSide = dir === "rtl" ? Position.Left : Position.Right;
  const single = step.exits.length === 1 && step.exits[0]?.id === FLOW_NEXT;
  return (
    <div
      dir={dir}
      style={{ width: FLOW_NODE_WIDTH }}
      className={cn(
        "bg-card text-card-foreground rounded-lg border text-start shadow-sm",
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
        <p
          dir="auto"
          className="text-muted-foreground line-clamp-3 border-t px-3 py-2 text-xs break-words"
        >
          {step.summary}
        </p>
      )}
      {single ? (
        <Handle type="source" position={Position.Bottom} id={FLOW_NEXT} />
      ) : (
        step.exits.map((exit) => (
          <div
            key={exit.id}
            className="relative border-t px-3 py-1.5 text-xs font-medium"
          >
            <bdi className="block truncate">{exit.label}</bdi>
            <Handle type="source" position={exitSide} id={exit.id} />
          </div>
        ))
      )}
    </div>
  );
}
