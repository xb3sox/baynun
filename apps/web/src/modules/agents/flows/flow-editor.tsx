"use client";

import dynamic from "next/dynamic";
import { useCallback, useMemo, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Card, CardContent, CardHeader } from "@workspace/ui-web/card";
import { useDirection } from "@workspace/ui-web/direction";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";

import { FlowInspector, OptionSelect } from "./flow-inspector";
import { FlowSaveError } from "./flow-save-error";
import {
  addFlowNode,
  FLOW_BUTTONS_MAX,
  FLOW_BUTTON_LABEL_MAX_LENGTH,
  FLOW_CONDITION_EXITS,
  FLOW_HTTP_EXITS,
  FLOW_KEYWORD_MAX_LENGTH,
  FLOW_KEYWORDS_MAX,
  FLOW_NAME_MAX_LENGTH,
  FLOW_NEXT,
  FLOW_NODES_MAX,
  FLOW_PALETTE,
  FLOW_TEXT_MAX_LENGTH,
  FLOW_TRIGGER_LABEL_MAX_LENGTH,
  FLOW_TRIGGER_TYPES,
  FLOW_VALUE_MAX_LENGTH,
  FLOWS_MAX,
  flowListProblems,
  flowProblems,
  makeFlowId,
  moveFlowNode,
  parseKeywords,
  removeFlowNode,
  setExit,
  updateFlowNode,
  withFlow,
} from "./flows";

import type { FlowCanvasStep } from "./flow-canvas";
import type { FlowTool } from "./flow-inspector";
import type {
  FlowDraft,
  FlowListProblem,
  FlowNode,
  FlowOperator,
  FlowProblemCode,
  FlowTrigger,
} from "./flows";
import type { AriaLabelConfig } from "@xyflow/react";

const ID = "flow-editor";

// The canvas needs the browser (measuring, pointer events): no SSR.
const FlowCanvas = dynamic(() => import("./flow-canvas"), {
  ssr: false,
  loading: () => <Skeleton className="h-[34rem] w-full" />,
});

/** The limit each problem message names. */
const PROBLEM_MAX: Partial<Record<FlowProblemCode | FlowListProblem, number>> =
  {
    nameTooLong: FLOW_NAME_MAX_LENGTH,
    tooManyKeywords: FLOW_KEYWORDS_MAX,
    keywordTooLong: FLOW_KEYWORD_MAX_LENGTH,
    labelTooLong: FLOW_TRIGGER_LABEL_MAX_LENGTH,
    tooManyNodes: FLOW_NODES_MAX,
    textTooLong: FLOW_TEXT_MAX_LENGTH,
    tooManyButtons: FLOW_BUTTONS_MAX,
    buttonLabelTooLong: FLOW_BUTTON_LABEL_MAX_LENGTH,
    valueTooLong: FLOW_VALUE_MAX_LENGTH,
    tooMany: FLOWS_MAX,
  };

/**
 * Edits one flow on the canvas (issue #494): its name, trigger and steps.
 * Saving sends the agent's whole list, on a new draft version.
 */
export function FlowEditor({
  initial,
  saved,
  tools,
  readOnly,
  pending,
  error,
  onSave,
  onClose,
}: {
  initial: FlowDraft;
  /** The agent's saved flows, to check the list rules. */
  saved: FlowDraft[];
  tools: FlowTool[];
  readOnly: boolean;
  pending: boolean;
  error: unknown;
  onSave: (draft: FlowDraft) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const dir = useDirection() === "rtl" ? "rtl" : "ltr";
  const [draft, setDraft] = useState(initial);
  const [history, setHistory] = useState<
    { draft: FlowDraft; selectedId: string | null; keywords: string }[]
  >([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [keywordsText, setKeywordsText] = useState(
    initial.trigger.type === "keyword"
      ? initial.trigger.keywords.join(", ")
      : "",
  );
  const [showProblems, setShowProblems] = useState(false);

  const toolIds = useMemo(() => new Set(tools.map((tool) => tool.id)), [tools]);
  const toolName = useMemo(
    () => new Map(tools.map((tool) => [tool.id, tool.name])),
    [tools],
  );
  const problems = flowProblems(draft, toolIds);
  const listProblems = flowListProblems(withFlow(saved, draft));
  const problemIds = new Set(
    showProblems
      ? problems.flatMap((problem) => (problem.nodeId ? [problem.nodeId] : []))
      : [],
  );

  const problemText = (code: FlowProblemCode | FlowListProblem) =>
    t(`agents.flows.problems.${code}`, { max: PROBLEM_MAX[code] });

  const describe = useCallback(
    (node: FlowNode): FlowCanvasStep => ({
      title: t(`agents.flows.nodes.${node.type}`),
      summary: summaryOf(node, {
        operator: (operator) =>
          t(`agents.flows.inspector.operators.${operator}`),
        tool: (id) =>
          id
            ? (toolName.get(id) ?? t("agents.flows.inspector.toolUnavailable"))
            : t("agents.flows.inspector.noTool"),
      }),
      exits: exitsOf(node).map((exit) => ({
        id: exit.id,
        label:
          exit.kind === "button"
            ? t("agents.flows.inspector.exitButton", { label: exit.label })
            : t(`agents.flows.inspector.exits.${exit.kind}`),
      })),
    }),
    [t, toolName],
  );

  const ariaLabels = useMemo<Partial<AriaLabelConfig>>(
    () => ({
      "node.a11yDescription.default": t("agents.flows.canvas.nodeDescription"),
      "node.a11yDescription.keyboardDisabled": t(
        "agents.flows.canvas.nodeDescription",
      ),
      "node.a11yDescription.ariaLiveMessage": ({ x, y }) =>
        t("agents.flows.canvas.nodeMoved", { x, y }),
      "edge.a11yDescription.default": t("agents.flows.canvas.edgeDescription"),
      "controls.ariaLabel": t("agents.flows.canvas.controls"),
      "controls.zoomIn.ariaLabel": t("agents.flows.canvas.zoomIn"),
      "controls.zoomOut.ariaLabel": t("agents.flows.canvas.zoomOut"),
      "controls.fitView.ariaLabel": t("agents.flows.canvas.fitView"),
      "controls.interactive.ariaLabel": t("agents.flows.canvas.interactive"),
      "handle.ariaLabel": t("agents.flows.canvas.handle"),
    }),
    [t],
  );

  // Keep a bounded local history. Undo never touches the saved version.
  const remember = () =>
    setHistory((previous) => [
      ...previous.slice(-29),
      { draft, selectedId, keywords: keywordsText },
    ]);
  const undo = () => {
    const last = history.at(-1);
    if (!last || pending || readOnly) return;
    setDraft(last.draft);
    setSelectedId(last.selectedId);
    setKeywordsText(last.keywords);
    setShowProblems(false);
    setHistory(history.slice(0, -1));
  };
  const update = (next: (current: FlowDraft) => FlowDraft) => {
    remember();
    setDraft((current) => next(current));
  };

  const setTrigger = (trigger: FlowTrigger) =>
    update((current) => ({ ...current, trigger }));

  const changeTriggerType = (type: string) => {
    if (type === "conversation_start") setTrigger({ type });
    if (type === "keyword") {
      setTrigger({ type, keywords: parseKeywords(keywordsText) });
    }
    if (type === "button") {
      setTrigger({
        type,
        label:
          draft.trigger.type === "button"
            ? draft.trigger.label
            : draft.name.slice(0, FLOW_TRIGGER_LABEL_MAX_LENGTH),
      });
    }
  };

  const addStep = (type: (typeof FLOW_PALETTE)[number]) => {
    const result = addFlowNode(draft, type, makeFlowId, selectedId);
    remember();
    setDraft(result.flow);
    setSelectedId(result.nodeId);
  };

  const save = () => {
    if (readOnly || pending) return;
    if (problems.length > 0 || listProblems.length > 0) {
      setShowProblems(true);
      const first = problems.find((problem) => problem.nodeId);
      if (first?.nodeId) setSelectedId(first.nodeId);
      return;
    }
    onSave(draft);
  };

  const selected = draft.nodes.find((node) => node.id === selectedId) ?? null;
  const flowLevelProblems = [
    ...problems.filter((problem) => !problem.nodeId).map((p) => p.code),
    ...listProblems,
  ];
  const stepProblems = (nodeId: string) =>
    problems
      .filter((problem) => problem.nodeId === nodeId)
      .map((problem) => problemText(problem.code));
  const invalidSteps = draft.nodes.filter(
    (node) => stepProblems(node.id).length > 0,
  );

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("agents.flows.editor.back")}
            disabled={pending}
            onClick={onClose}
          >
            <Icons.ArrowLeft aria-hidden className="rtl:rotate-180" />
          </Button>
          <h2 className="truncate font-semibold">
            {initial.id
              ? t("agents.flows.editor.editTitle")
              : t("agents.flows.editor.newTitle")}
          </h2>
        </div>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={pending || !history.length}
              onClick={undo}
            >
              {t("agents.flows.editor.undo")}
            </Button>
            <Button type="button" disabled={pending} onClick={save}>
              {pending && <Spinner aria-hidden />}
              {pending
                ? t("agents.flows.saving")
                : t("agents.flows.editor.save")}
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-5 px-4 pb-4 sm:px-5 sm:pb-5">
        {readOnly && (
          <p className="text-muted-foreground text-xs">
            {t("agents.flows.readOnly")}
          </p>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${ID}-name`}>
              {t("agents.flows.editor.nameLabel")}
            </FieldLabel>
            <Input
              id={`${ID}-name`}
              dir="auto"
              maxLength={FLOW_NAME_MAX_LENGTH}
              value={draft.name}
              readOnly={readOnly}
              onChange={(event) =>
                update((current) => ({ ...current, name: event.target.value }))
              }
            />
          </Field>
          <Field
            orientation="horizontal"
            className="items-center gap-3 md:pt-7"
          >
            <Switch
              id={`${ID}-enabled`}
              checked={draft.enabled}
              disabled={readOnly}
              onCheckedChange={(enabled) =>
                update((current) => ({ ...current, enabled }))
              }
            />
            <div className="flex flex-col">
              <FieldLabel htmlFor={`${ID}-enabled`}>
                {t("agents.flows.editor.enabledLabel")}
              </FieldLabel>
              <FieldDescription>
                {t("agents.flows.editor.enabledHint")}
              </FieldDescription>
            </div>
          </Field>
          <OptionSelect
            label={t("agents.flows.editor.triggerLabel")}
            value={draft.trigger.type}
            disabled={readOnly}
            items={FLOW_TRIGGER_TYPES.map((type) => ({
              value: type,
              label: t(`agents.flows.editor.triggers.${type}`),
            }))}
            onChange={changeTriggerType}
          />
          {draft.trigger.type === "keyword" && (
            <Field>
              <FieldLabel htmlFor={`${ID}-keywords`}>
                {t("agents.flows.editor.keywordsLabel")}
              </FieldLabel>
              <Input
                id={`${ID}-keywords`}
                dir="auto"
                value={keywordsText}
                readOnly={readOnly}
                onChange={(event) => {
                  setKeywordsText(event.target.value);
                  setTrigger({
                    type: "keyword",
                    keywords: parseKeywords(event.target.value),
                  });
                }}
              />
              <FieldDescription>
                {t("agents.flows.editor.keywordsHint")}
              </FieldDescription>
            </Field>
          )}
          {draft.trigger.type === "button" && (
            <Field>
              <FieldLabel htmlFor={`${ID}-button`}>
                {t("agents.flows.editor.buttonLabel")}
              </FieldLabel>
              <Input
                id={`${ID}-button`}
                dir="auto"
                maxLength={FLOW_TRIGGER_LABEL_MAX_LENGTH}
                value={draft.trigger.label}
                readOnly={readOnly}
                onChange={(event) =>
                  setTrigger({ type: "button", label: event.target.value })
                }
              />
              <FieldDescription>
                {t("agents.flows.editor.buttonHint")}
              </FieldDescription>
            </Field>
          )}
        </div>

        {showProblems &&
          (flowLevelProblems.length > 0 || invalidSteps.length > 0) && (
            <Alert variant="destructive">
              <Icons.TriangleAlert />
              <AlertTitle>{t("agents.flows.editor.problemsTitle")}</AlertTitle>
              <AlertDescription>
                <ul className="list-disc ps-4">
                  {flowLevelProblems.map((code) => (
                    <li key={code}>{problemText(code)}</li>
                  ))}
                  {invalidSteps.map((node) => (
                    <li key={node.id}>
                      <button
                        type="button"
                        className="underline underline-offset-2"
                        onClick={() => setSelectedId(node.id)}
                      >
                        {t("agents.flows.editor.problemIn", {
                          step: describe(node).title,
                          problem: stepProblems(node.id).join(" "),
                        })}
                      </button>
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        {error ? <FlowSaveError error={error} /> : null}

        {!readOnly && (
          <div
            role="toolbar"
            aria-label={t("agents.flows.editor.paletteLabel")}
            className="flex flex-wrap gap-2"
          >
            {FLOW_PALETTE.map((type) => (
              <Button
                key={type}
                type="button"
                variant="outline"
                size="sm"
                disabled={draft.nodes.length >= FLOW_NODES_MAX}
                aria-label={t("agents.flows.editor.add", {
                  type: t(`agents.flows.nodes.${type}`),
                })}
                onClick={() => addStep(type)}
              >
                <Icons.Plus aria-hidden />
                {t(`agents.flows.nodes.${type}`)}
              </Button>
            ))}
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="flex min-w-0 flex-col gap-2">
            <FlowCanvas
              flow={draft}
              dir={dir}
              label={t("agents.flows.editor.canvasLabel")}
              describedBy={`${ID}-canvas-hint`}
              selectedId={selectedId}
              problemIds={problemIds}
              readOnly={readOnly}
              ariaLabels={ariaLabels}
              describe={describe}
              onSelect={setSelectedId}
              onMove={(nodeId, position) =>
                update((current) => moveFlowNode(current, nodeId, position))
              }
              onRemove={(nodeId) => {
                update((current) => removeFlowNode(current, nodeId));
                setSelectedId((current) =>
                  current === nodeId ? null : current,
                );
              }}
              onConnect={(source, exit, target) =>
                update((current) =>
                  setExit(current, source, exit, target, makeFlowId),
                )
              }
              onDisconnect={(edgeId) =>
                update((current) => ({
                  ...current,
                  edges: current.edges.filter((edge) => edge.id !== edgeId),
                }))
              }
            />
            <p
              id={`${ID}-canvas-hint`}
              className="text-muted-foreground text-xs"
            >
              {t("agents.flows.editor.canvasHint")}
            </p>
          </div>
          <aside
            aria-label={t("agents.flows.inspector.title")}
            className="flex flex-col gap-4 rounded-lg border p-4"
          >
            <OptionSelect
              label={t("agents.flows.inspector.stepLabel")}
              value={selectedId ?? ""}
              items={draft.nodes.map((node) => {
                const step = describe(node);
                return {
                  value: node.id,
                  label: step.summary
                    ? `${step.title}: ${step.summary.slice(0, 40)}`
                    : step.title,
                };
              })}
              onChange={setSelectedId}
            />
            {selected ? (
              <FlowInspector
                key={selected.id}
                flow={draft}
                node={selected}
                tools={tools}
                readOnly={readOnly}
                problems={showProblems ? stepProblems(selected.id) : []}
                describe={describe}
                onChange={(node) =>
                  update((current) => updateFlowNode(current, node))
                }
                onExit={(exit, target) =>
                  update((current) =>
                    setExit(current, selected.id, exit, target, makeFlowId),
                  )
                }
                onDelete={() => {
                  update((current) => removeFlowNode(current, selected.id));
                  setSelectedId(null);
                }}
              />
            ) : null}
          </aside>
        </div>
      </CardContent>
    </Card>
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
