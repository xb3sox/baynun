"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { useMediaQuery } from "@workspace/ui-web";
import { Button } from "@workspace/ui-web/button";
import { useDirection } from "@workspace/ui-web/direction";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";

import { FlowAddStep } from "./flow-add-step";
import { FlowEditorBar } from "./flow-editor-bar";
import { OptionSelect } from "./flow-fields";
import { FlowInspector } from "./flow-inspector";
import { useFlowProblemText } from "./flow-problem-text";
import { FlowProblems } from "./flow-problems";
import { FlowSaveError } from "./flow-save-error";
import { FlowStepList } from "./flow-step-list";
import { FlowTriggerFields } from "./flow-trigger-fields";
import {
  addFlowNode,
  FLOW_TRIGGER_PROBLEMS,
  flowListProblems,
  flowProblems,
  makeFlowId,
  moveFlowNode,
  removeFlowNode,
  setExit,
  updateFlowNode,
  withFlow,
} from "./flows";
import { useStepText } from "./use-step-text";
import { useUnsavedFlow } from "./use-unsaved-flow";

import type { FlowTool } from "./flow-inspector";
import type { FlowDraft, PaletteNodeType } from "./flows";
import type { AriaLabelConfig } from "@xyflow/react";

const ID = "flow-editor";

// The canvas needs the browser (measuring, pointer events): no SSR.
const FlowCanvas = dynamic(() => import("./flow-canvas"), {
  ssr: false,
  loading: () => <Skeleton className="size-full" />,
});

/**
 * Edits one flow (issue #494): its name, start and steps. A wide screen has
 * the canvas beside the open step; a phone has the steps as a list. Saving
 * sends the agent's whole list, on a new draft version.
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
  const { t } = useTranslation(["dashboard", "common"]);
  const dir = useDirection() === "rtl" ? "rtl" : "ltr";
  const isPhone = useMediaQuery("(max-width: 767px)");
  const problemText = useFlowProblemText();
  const startId = initial.nodes.find((node) => node.type === "start")?.id ?? "";
  const [draft, setDraft] = useState(initial);
  const [history, setHistory] = useState<
    { draft: FlowDraft; selectedId: string }[]
  >([]);
  const [selectedId, setSelectedId] = useState(startId);
  const [attempt, setAttempt] = useState(0);
  const [isStepOpen, setIsStepOpen] = useState(false);
  const [isMapOpen, setIsMapOpen] = useState(false);
  const isChanged = JSON.stringify(draft) !== JSON.stringify(initial);
  const isDirty = !readOnly && !pending && isChanged;
  const unsaved = useUnsavedFlow(isDirty);
  // The row that opened the editor is gone: keyboard focus starts here.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => root.current?.focus({ preventScroll: true }), []);

  const toolIds = useMemo(() => new Set(tools.map((tool) => tool.id)), [tools]);
  const toolName = useMemo(
    () => new Map(tools.map((tool) => [tool.id, tool.name])),
    [tools],
  );

  const describe = useStepText(toolName, draft.trigger);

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
    setHistory((previous) => [...previous.slice(-29), { draft, selectedId }]);
  const update = (next: (current: FlowDraft) => FlowDraft) => {
    remember();
    setDraft((current) => next(current));
  };
  const undo = () => {
    const last = history.at(-1);
    if (!last || pending || readOnly) return;
    setDraft(last.draft);
    setSelectedId(last.selectedId);
    setHistory(history.slice(0, -1));
  };

  const open = (nodeId: string) => {
    setSelectedId(nodeId);
    if (isPhone) {
      setIsMapOpen(false);
      setIsStepOpen(true);
    }
  };
  const addStep = (type: PaletteNodeType) => {
    const result = addFlowNode(draft, type, makeFlowId, selectedId);
    remember();
    setDraft(result.flow);
    open(result.nodeId);
  };
  const remove = (nodeId: string) => {
    update((current) => removeFlowNode(current, nodeId));
    if (selectedId === nodeId) {
      setSelectedId(startId);
      setIsStepOpen(false);
    }
  };

  const problems = flowProblems(draft, toolIds);
  const listProblems = flowListProblems(withFlow(saved, draft));
  const isShown = attempt > 0;
  const stepCodes = (nodeId: string) =>
    problems
      .filter((problem) =>
        nodeId === startId && FLOW_TRIGGER_PROBLEMS.has(problem.code)
          ? true
          : problem.nodeId === nodeId,
      )
      .map((problem) => problem.code);
  const problemIds = new Set(
    isShown
      ? draft.nodes
          .filter((node) => stepCodes(node.id).length > 0)
          .map((node) => node.id)
      : [],
  );
  const lines = isShown
    ? [
        ...problems
          .filter(
            (problem) =>
              !problem.nodeId && !FLOW_TRIGGER_PROBLEMS.has(problem.code),
          )
          .map((problem) => ({
            key: problem.code,
            text: problemText(problem.code),
          })),
        ...listProblems.map((code) => ({ key: code, text: problemText(code) })),
        ...draft.nodes
          .filter((node) => problemIds.has(node.id))
          .map((node) => ({
            key: node.id,
            nodeId: node.id,
            text: t("agents.flows.editor.problemIn", {
              step: describe(node).title,
              problem: stepCodes(node.id).map(problemText).join(" "),
            }),
          })),
      ]
    : [];

  const save = () => {
    if (readOnly || pending) return;
    if (problems.length > 0 || listProblems.length > 0) {
      setAttempt((count) => count + 1);
      const first = draft.nodes.find((node) => stepCodes(node.id).length > 0);
      if (first) setSelectedId(first.id);
      return;
    }
    onSave(draft);
  };

  const selected =
    draft.nodes.find((node) => node.id === selectedId) ?? draft.nodes[0];

  const step = selected ? (
    <>
      {selected.type === "start" && (
        <FlowTriggerFields
          draft={draft}
          readOnly={readOnly}
          problems={isShown ? stepCodes(startId) : []}
          onChange={(trigger) => update((current) => ({ ...current, trigger }))}
        />
      )}
      <FlowInspector
        flow={draft}
        node={selected}
        tools={tools}
        readOnly={readOnly}
        problems={isShown ? stepCodes(selected.id) : []}
        describe={describe}
        onChange={(node) => update((current) => updateFlowNode(current, node))}
        onExit={(exit, target) =>
          update((current) =>
            setExit(current, selected.id, exit, target, makeFlowId),
          )
        }
        onDelete={() => remove(selected.id)}
      />
    </>
  ) : null;

  const canvas = (
    <FlowCanvas
      flow={draft}
      dir={dir}
      className="h-full"
      label={t("agents.flows.editor.canvasLabel")}
      endLabel={t("agents.flows.editor.flowEnds")}
      describedBy={`${ID}-canvas-hint`}
      selectedId={selectedId}
      problemIds={problemIds}
      readOnly={readOnly}
      ariaLabels={ariaLabels}
      describe={describe}
      onSelect={(nodeId) => {
        // A click on the empty canvas keeps the step in the panel.
        if (nodeId) setSelectedId(nodeId);
      }}
      onMove={(positions) =>
        update((current) =>
          [...positions].reduce(
            (flow, [nodeId, position]) => moveFlowNode(flow, nodeId, position),
            current,
          ),
        )
      }
      onRemove={remove}
      onConnect={(source, exit, target) =>
        update((current) => setExit(current, source, exit, target, makeFlowId))
      }
      onDisconnect={(edgeId) =>
        update((current) => ({
          ...current,
          edges: current.edges.filter((edge) => edge.id !== edgeId),
        }))
      }
    />
  );

  return (
    <div
      ref={root}
      tabIndex={-1}
      className="@container w-full min-w-0 pt-2 outline-none"
    >
      {/* Wide: the canvas takes what the window has left, so its controls stay in view. */}
      <div className="flex flex-col gap-4 @3xl:h-[clamp(32rem,calc(100dvh-19.5rem),52rem)]">
        <FlowEditorBar
          name={draft.name}
          isOn={draft.enabled}
          readOnly={readOnly}
          pending={pending}
          canUndo={history.length > 0}
          canSave={!initial.id || isChanged}
          onName={(name) => update((current) => ({ ...current, name }))}
          onToggle={(enabled) => update((current) => ({ ...current, enabled }))}
          onUndo={undo}
          onMap={isPhone ? () => setIsMapOpen(true) : undefined}
          onSave={save}
          onBack={() => unsaved.ask(onClose)}
        />
        {readOnly && (
          <p className="text-muted-foreground text-sm">
            {t("agents.flows.readOnly")}
          </p>
        )}
        <FlowProblems lines={lines} attempt={attempt} onOpen={open} />
        {error ? <FlowSaveError error={error} /> : null}

        {isPhone ? (
          <>
            <FlowStepList
              flow={draft}
              problemIds={problemIds}
              describe={describe}
              onOpen={open}
            />
            {readOnly ? null : (
              <div className="grid">
                <FlowAddStep count={draft.nodes.length} onAdd={addStep} />
              </div>
            )}
            <Sheet open={isStepOpen} onOpenChange={setIsStepOpen}>
              <SheetContent side="bottom" size="md" className="max-h-[85dvh]">
                <SheetHeader>
                  <SheetTitle className="text-base font-semibold">
                    {selected ? describe(selected).title : ""}
                  </SheetTitle>
                </SheetHeader>
                <SheetBody className="flex flex-col gap-4">{step}</SheetBody>
                <SheetFooter>
                  <Button type="button" onClick={() => setIsStepOpen(false)}>
                    {t("common:done")}
                  </Button>
                </SheetFooter>
              </SheetContent>
            </Sheet>
            <Sheet open={isMapOpen} onOpenChange={setIsMapOpen}>
              <SheetContent
                side="bottom"
                size="lg"
                className="data-[side=bottom]:h-[85dvh]"
              >
                <SheetHeader>
                  <SheetTitle className="text-base font-semibold">
                    {t("agents.flows.editor.map")}
                  </SheetTitle>
                </SheetHeader>
                <div className="min-h-0 flex-1 border-t">{canvas}</div>
                <p id={`${ID}-canvas-hint`} className="sr-only">
                  {t("agents.flows.editor.canvasHint")}
                </p>
                {selected ? (
                  <SheetFooter>
                    <Button type="button" onClick={() => open(selected.id)}>
                      {t("agents.flows.editor.openStep", {
                        step: describe(selected).title,
                      })}
                    </Button>
                  </SheetFooter>
                ) : null}
              </SheetContent>
            </Sheet>
          </>
        ) : (
          <div className="grid gap-4 @3xl:min-h-0 @3xl:flex-1 @3xl:grid-cols-[minmax(0,1fr)_20rem] @3xl:grid-rows-[minmax(0,1fr)]">
            <div className="flex min-h-0 min-w-0 flex-col gap-2">
              <div className="bg-muted/40 relative h-105 overflow-hidden rounded-xl border @3xl:h-auto @3xl:flex-1">
                {readOnly ? null : (
                  <div className="absolute start-3 top-3 z-10">
                    <FlowAddStep count={draft.nodes.length} onAdd={addStep} />
                  </div>
                )}
                {canvas}
              </div>
              <p id={`${ID}-canvas-hint`} className="sr-only">
                {t("agents.flows.editor.canvasHint")}
              </p>
            </div>
            <aside
              aria-label={t("agents.flows.inspector.title")}
              className="bg-card flex min-h-0 flex-col gap-4 overflow-y-auto rounded-xl border p-4"
            >
              <OptionSelect
                label={t("agents.flows.inspector.stepLabel")}
                value={selectedId}
                items={draft.nodes.map((node) => {
                  const item = describe(node);
                  return {
                    value: node.id,
                    label: item.summary
                      ? `${item.title}: ${item.summary.slice(0, 40)}`
                      : item.title,
                  };
                })}
                onChange={setSelectedId}
              />
              {step}
            </aside>
          </div>
        )}
      </div>

      <LeaveGuard isDirty={isDirty} />
      <ConfirmDialog
        open={unsaved.isAsking}
        onOpenChange={(isOpen) => !isOpen && unsaved.stay()}
        title={t("common:ui.leaveTitle")}
        description={t("common:ui.leaveDescription")}
        confirmLabel={t("common:ui.leave")}
        cancelLabel={t("common:ui.keepEditing")}
        destructive
        onConfirm={unsaved.leave}
      />
    </div>
  );
}
