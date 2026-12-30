"use client";

import { useEffect, useRef, useState } from "react";

import { copyToClipboard } from "~/modules/agents/lib/deploy";

const FEEDBACK_MS = 2500;

/** Copies text and says for a moment whether it worked. */
export function useCopyFeedback() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async (text: string) => {
    const isCopied = await copyToClipboard(text);
    setState(isCopied ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), FEEDBACK_MS);
    return isCopied;
  };
  return { state, copy };
}
