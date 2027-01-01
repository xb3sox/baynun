"use client";

import * as React from "react";

import { cn } from "@workspace/ui";

/**
 * A table wider than its container takes focus, so the arrow keys can scroll
 * it (WCAG 2.1.1), and is named by its caption. One that fits is no Tab stop.
 */
function useScrollableRegion() {
  const [region, setRegion] = React.useState<{ label?: string } | null>(null);
  const ref = React.useCallback((container: HTMLDivElement | null) => {
    const table = container?.querySelector("table");
    if (!container || !table || typeof ResizeObserver === "undefined") return;
    // Also runs once when observing starts.
    const observer = new ResizeObserver(() => {
      const isWider = container.scrollWidth > container.clientWidth;
      const label = table.caption?.textContent.trim() || undefined;
      setRegion((current) => {
        if (!isWider) return null;
        return current?.label === label && current ? current : { label };
      });
    });
    observer.observe(container);
    observer.observe(table);
    return () => observer.disconnect();
  }, []);
  return { ref, region };
}

function Table({ className, ...props }: React.ComponentProps<"table">) {
  const { ref, region } = useScrollableRegion();
  return (
    <div
      ref={ref}
      data-slot="table-container"
      {...(region && {
        tabIndex: 0,
        ...(region.label && { role: "region", "aria-label": region.label }),
      })}
      className="focus-visible:outline-ring relative w-full overflow-x-auto outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b", className)}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  );
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "bg-muted/50 border-t font-medium [&>tr]:last:border-b-0",
        className,
      )}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "hover:bg-muted/50 data-[state=selected]:bg-accent border-b transition-colors",
        className,
      )}
      {...props}
    />
  );
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "text-muted-foreground h-10 px-4 text-start align-middle text-xs font-medium whitespace-nowrap [&:has([role=checkbox])]:pe-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "h-12 px-4 py-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pe-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("text-muted-foreground mt-4 text-sm", className)}
      {...props}
    />
  );
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
};
