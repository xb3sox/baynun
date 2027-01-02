"use client";

import { useEffect, useState } from "react";

import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

const RESET_MS = 3000;

const COPY_ICONS = {
  idle: Icons.Copy,
  copied: Icons.Check,
  failed: Icons.TriangleAlert,
} as const;

/** Copies an absolute link built from this page's origin (issue #580). */
export function CopyLinkButton({
  path,
  label,
  copiedLabel,
  failedLabel,
}: {
  readonly path: string;
  readonly label: string;
  readonly copiedLabel: string;
  readonly failedLabel: string;
}) {
  const [state, setState] = useState<keyof typeof COPY_ICONS>("idle");
  const Icon = COPY_ICONS[state];

  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), RESET_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  const handleClick = async () => {
    try {
      await navigator.clipboard.writeText(
        new URL(path, window.location.origin).toString(),
      );
      setState("copied");
    } catch {
      // The browser refused: an old one, or a page without permission.
      setState("failed");
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => void handleClick()}
      className={cn(state !== "failed" && "max-sm:aspect-square max-sm:px-0")}
    >
      <Icon aria-hidden />
      <span
        aria-live="polite"
        className={cn(state !== "failed" && "max-sm:sr-only")}
      >
        {{ idle: label, copied: copiedLabel, failed: failedLabel }[state]}
      </span>
    </Button>
  );
}
