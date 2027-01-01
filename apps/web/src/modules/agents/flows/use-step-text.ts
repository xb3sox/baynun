"use client";

import { useCallback } from "react";

import { useTranslation } from "@workspace/i18n";

import { isolate } from "~/modules/common/records/format";

import { FLOW_CONDITION_EXITS, FLOW_HTTP_EXITS, FLOW_NEXT } from "./flows";

import type { FlowCanvasStep } from "./flow-canvas";
import type { FlowNode, FlowOperator, FlowTrigger } from "./flows";

/** What starts a flow, in a few words; empty while it is not filled in. */
export function useTriggerText() {
  const { t, i18n } = useTranslation("dashboard");
  const comma = i18n.dir(i18n.language) === "rtl" ? "، " : ", ";
  return useCallback(
    (trigger: FlowTrigger): string => {
      switch (trigger.type) {
        case "conversation_start":
          return t("agents.flows.triggerSummary.conversation_start");
        case "keyword":
          return trigger.keywords.length > 0
            ? t("agents.flows.triggerSummary.keyword", {
                // Each word keeps its own direction; the row reads in page order.
                keywords: trigger.keywords.map(isolate).join(comma),
              })
            : "";
        case "button":
          return trigger.label.trim()
            ? t("agents.flows.triggerSummary.button", {
                label: isolate(trigger.label),
              })
            : "";
      }
    },
    [t, comma],
  );
}

/** What a step is called, says and leads out by, in the reader's language. */
export function useStepText(
  toolName: ReadonlyMap<string, string>,
  trigger: FlowTrigger,
) {
  const { t } = useTranslation("dashboard");
  const triggerText = useTriggerText();
  return useCallback(
    (node: FlowNode): FlowCanvasStep => ({
      title: t(`agents.flows.nodes.${node.type}`),
      summary:
        node.type === "start"
          ? triggerText(trigger)
          : summaryOf(node, {
              operator: (operator) =>
                t(`agents.flows.inspector.operators.${operator}`),
              tool: (id) =>
                id
                  ? (toolName.get(id) ??
                    t("agents.flows.inspector.toolUnavailable"))
                  : t("agents.flows.inspector.noTool"),
            }),
      exits: exitsOf(node).map((exit) => ({
        id: exit.id,
        label:
          exit.kind === "button"
            ? t("agents.flows.inspector.exitButton", {
                label: isolate(exit.label),
              })
            : t(`agents.flows.inspector.exits.${exit.kind}`),
      })),
    }),
    [t, toolName, trigger, triggerText],
  );
}

type ExitKind =
  | "next"
  | "button"
  | (typeof FLOW_CONDITION_EXITS)[number]
  | (typeof FLOW_HTTP_EXITS)[number];

/** A node's exits with what names them (a button's own label). */
function exitsOf(
  node: FlowNode,
): Array<{ id: string; kind: ExitKind; label: string }> {
  switch (node.type) {
    case "buttons":
      return node.data.buttons.map((button, index) => ({
        id: button.id,
        kind: "button",
        label: button.label.trim() || String(index + 1),
      }));
    case "condition":
      return FLOW_CONDITION_EXITS.map((id) => ({ id, kind: id, label: id }));
    case "http":
      return FLOW_HTTP_EXITS.map((id) => ({ id, kind: id, label: id }));
    case "handoff":
    case "ai":
    case "end":
      return [];
    default:
      return [{ id: FLOW_NEXT, kind: "next", label: FLOW_NEXT }];
  }
}

/** One line under a step's title on the canvas. */
function summaryOf(
  node: FlowNode,
  names: {
    operator: (operator: FlowOperator) => string;
    tool: (id: string | null) => string;
  },
): string {
  switch (node.type) {
    case "message":
    case "buttons":
    case "question":
      return node.data.text.trim();
    case "condition":
      return [
        node.data.variable,
        names.operator(node.data.operator),
        node.data.value ?? "",
      ]
        .filter(Boolean)
        .join(" ");
    case "http":
      return names.tool(node.data.toolId);
    case "handoff":
    case "end":
      return node.data.text?.trim() ?? "";
    default:
      return "";
  }
}
