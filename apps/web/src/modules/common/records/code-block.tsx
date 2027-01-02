/** Code to paste on a website. Always left to right. */
export function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <pre
      dir="ltr"
      aria-label={label}
      className="bg-muted/60 text-foreground rounded-lg border p-3 text-start font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
    >
      <code>{code}</code>
    </pre>
  );
}
