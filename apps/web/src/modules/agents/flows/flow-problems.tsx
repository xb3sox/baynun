"use client";

import { useEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";

export interface FlowProblemLine {
  key: string;
  text: string;
  /** The step to open; none for a rule across flows. */
  nodeId?: string;
}

/** What stops the save, each line leading to its step. */
export function FlowProblems({
  lines,
  attempt,
  onOpen,
}: {
  lines: FlowProblemLine[];
  /** Counts the refused saves: each one moves the reader here. */
  attempt: number;
  onOpen: (nodeId: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (attempt > 0) ref.current?.focus();
  }, [attempt]);
  if (lines.length === 0) return null;
  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="focus-visible:outline-ring flex flex-wrap items-baseline gap-x-3 rounded-sm text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-solid"
    >
      <p className="font-medium">{t("agents.flows.editor.problemsTitle")}</p>
      <ul className="flex min-w-0 flex-wrap gap-x-4">
        {lines.map((line) => (
          <li key={line.key} className="text-destructive">
            {line.nodeId ? (
              <button
                type="button"
                className="focus-visible:outline-ring min-h-7 cursor-pointer rounded-sm text-start underline underline-offset-4 outline-none focus-visible:outline-2 focus-visible:outline-solid max-md:min-h-11"
                onClick={() => line.nodeId && onOpen(line.nodeId)}
              >
                {line.text}
              </button>
            ) : (
              line.text
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
