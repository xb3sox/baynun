import { cn } from "@workspace/ui";

/** The agent is writing. The label is read once; the dots are decoration. */
function TypingDots({
  label,
  className,
  ...props
}: React.ComponentProps<"span"> & { readonly label: string }) {
  return (
    <span
      data-slot="typing-dots"
      className={cn("inline-flex h-6 items-center gap-1", className)}
      {...props}
    >
      <span className="sr-only">{label}</span>
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          aria-hidden
          className="size-1.5 animate-pulse rounded-full bg-current opacity-60 motion-reduce:animate-none"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}

export { TypingDots };
