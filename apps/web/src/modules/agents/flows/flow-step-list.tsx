"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { FLOW_STEP_ICONS } from "./flow-step-icons";
import { exitTarget, orderedSteps } from "./flows";

import type { FlowCanvasStep } from "./flow-canvas";
import type { FlowDraft, FlowNode } from "./flows";

/** The flow as a numbered list: how a phone reads and edits it. */
export function FlowStepList({
  flow,
  problemIds,
  describe,
  onOpen,
}: {
  flow: FlowDraft;
  problemIds: ReadonlySet<string>;
  describe: (node: FlowNode) => FlowCanvasStep;
  onOpen: (nodeId: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const steps = orderedSteps(flow);
  const numbers = new Map(steps.map(({ node }, index) => [node.id, index + 1]));

  return (
    <ol
      aria-label={t("agents.flows.editor.stepsLabel")}
      className="bg-card divide-border divide-y overflow-hidden rounded-xl border"
    >
      {steps.map(({ node, isReached }) => {
        const step = describe(node);
        const Icon = FLOW_STEP_ICONS[node.type];
        // Where it goes next, said only when it is not simply the next line.
        const jumps = step.exits.flatMap((exit) => {
          const target = numbers.get(exitTarget(flow, node.id, exit.id) ?? "");
          const own = numbers.get(node.id) ?? 0;
          if (step.exits.length === 1 && target === own + 1) return [];
          return [{ ...exit, target }];
        });
        return (
          <li key={node.id}>
            <button
              type="button"
              id={`flow-step-${node.id}`}
              onClick={() => onOpen(node.id)}
              className="hover:bg-muted/50 focus-visible:outline-ring flex min-h-14 w-full cursor-pointer items-start gap-3 px-4 py-3 text-start text-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
            >
              <span className="text-muted-foreground w-4 shrink-0 tabular-nums">
                {numbers.get(node.id)}
              </span>
              <Icon
                aria-hidden
                className="text-muted-foreground mt-0.5 size-4 shrink-0"
              />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-medium">{step.title}</span>
                {step.summary ? (
                  <span className="text-muted-foreground line-clamp-2 break-words">
                    <bdi dir="auto">{step.summary}</bdi>
                  </span>
                ) : null}
                {jumps.map((exit) => (
                  <span key={exit.id} className="text-muted-foreground">
                    <bdi>
                      {exit.target
                        ? t("agents.flows.editor.goesTo", {
                            exit: exit.label,
                            number: exit.target,
                          })
                        : t("agents.flows.editor.goesNowhere", {
                            exit: exit.label,
                          })}
                    </bdi>
                  </span>
                ))}
                {isReached ? null : (
                  <span className="text-warning">
                    {t("agents.flows.editor.notConnected")}
                  </span>
                )}
              </span>
              {problemIds.has(node.id) ? (
                <Icons.TriangleAlert
                  aria-hidden
                  className={cn("text-destructive mt-0.5 size-4 shrink-0")}
                />
              ) : null}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
