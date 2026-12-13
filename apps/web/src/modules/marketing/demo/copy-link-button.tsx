"use client";

import { useState } from "react";

import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

/** Copies an absolute link built from this page's origin (issue #580). */
export function CopyLinkButton({
  path,
  label,
  copiedLabel,
}: {
  readonly path: string;
  readonly label: string;
  readonly copiedLabel: string;
}) {
  const [isCopied, setIsCopied] = useState(false);

  const handleClick = async () => {
    await navigator.clipboard.writeText(
      new URL(path, window.location.origin).toString(),
    );
    setIsCopied(true);
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => void handleClick()}
    >
      {isCopied ? <Icons.Check aria-hidden /> : <Icons.Copy aria-hidden />}
      <span aria-live="polite">{isCopied ? copiedLabel : label}</span>
    </Button>
  );
}
