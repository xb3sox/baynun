"use client";

import { Collapsible } from "@base-ui/react/collapsible";

import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

interface DisclosureProps extends Omit<Collapsible.Root.Props, "children"> {
  readonly label: React.ReactNode;
  /** The current value, so the row says something while it is closed. */
  readonly summary?: React.ReactNode;
  readonly children: React.ReactNode;
  readonly contentClassName?: string;
}

/**
 * One closed row for what most people never change. The panel stays in the
 * page while closed, so the browser's own search still finds its text.
 */
function Disclosure({
  label,
  summary,
  children,
  className,
  contentClassName,
  ...props
}: DisclosureProps) {
  return (
    <Collapsible.Root
      data-slot="disclosure"
      className={cn("flex flex-col", className)}
      {...props}
    >
      <Collapsible.Trigger className="group/disclosure focus-visible:outline-ring flex min-h-11 w-full cursor-pointer touch-manipulation items-center gap-3 rounded-md text-start text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid">
        <span className="shrink-0 font-medium">{label}</span>
        <span className="text-muted-foreground w-0 min-w-0 flex-1 truncate text-end">
          {summary}
        </span>
        <Icons.ChevronDown
          aria-hidden
          className="text-muted-foreground -me-0.5 size-4 shrink-0 transition-transform duration-(--duration-micro) group-data-panel-open/disclosure:rotate-180 motion-reduce:transition-none"
        />
      </Collapsible.Trigger>
      {/* The space is inside: on the panel it would show while closed. */}
      <Collapsible.Panel hiddenUntilFound>
        <div className={cn("pt-2 pb-4", contentClassName)}>{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

export { Disclosure };
export type { DisclosureProps };
