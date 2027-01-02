"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

/**
 * Copies an absolute link built from this page's origin (issue #580), and
 * says so to its caller only once the clipboard really has it.
 */
export function CopyButton({
  path,
  label,
  name,
  onCopied,
}: {
  readonly path: string;
  readonly label: string;
  /** Whose link it is, for screen readers. */
  readonly name: string;
  readonly onCopied?: () => void;
}) {
  const { t } = useTranslation("admin");
  const [isCopied, setIsCopied] = useState(false);

  const handleClick = async () => {
    await navigator.clipboard.writeText(
      new URL(path, window.location.origin).toString(),
    );
    setIsCopied(true);
    onCopied?.();
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => void handleClick()}
    >
      {isCopied ? <Icons.Check aria-hidden /> : <Icons.Copy aria-hidden />}
      <span aria-live="polite">{isCopied ? t("demo.copiedShort") : label}</span>
      <bdi className="sr-only">{name}</bdi>
    </Button>
  );
}
