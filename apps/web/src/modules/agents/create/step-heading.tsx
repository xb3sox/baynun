import { cn } from "@workspace/ui";

interface StepHeadingProps {
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly ref?: React.Ref<HTMLHeadingElement>;
  readonly className?: string;
}

/** The page's h1. A step change moves keyboard focus here. */
export function StepHeading({
  title,
  description,
  ref,
  className,
}: StepHeadingProps) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <h1
        id="create-step-heading"
        ref={ref}
        tabIndex={-1}
        className="text-2xl font-semibold tracking-tight text-balance outline-none"
      >
        {title}
      </h1>
      {description && (
        <p className="text-muted-foreground text-sm text-pretty">
          {description}
        </p>
      )}
    </div>
  );
}
