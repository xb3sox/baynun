import * as React from "react";

import { cn } from "@workspace/ui";

/**
 * The two card weights (#287): `raised` (default) for a section, `flat` for
 * a tile inside or beside one, such as a metric. Never more than these two.
 */
const CARD_VARIANTS = {
  raised: "bg-card text-card-foreground border shadow-sm",
  flat: "bg-muted/60 text-card-foreground",
} as const;

interface CardProps extends React.ComponentProps<"div"> {
  readonly variant?: keyof typeof CARD_VARIANTS;
}

export function Card({ className, variant = "raised", ...props }: CardProps) {
  return (
    <div
      data-slot="card"
      data-variant={variant}
      className={cn("rounded-xl", CARD_VARIANTS[variant], className)}
      {...props}
    />
  );
}

export function CardHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn("flex flex-col space-y-2 p-5", className)}
      {...props}
    />
  );
}

export function CardTitle({ className, ...props }: React.ComponentProps<"h3">) {
  return (
    <div
      data-slot="card-title"
      className={cn("text-base leading-snug font-semibold", className)}
      {...props}
    />
  );
}

export function CardDescription({
  className,
  ...props
}: React.ComponentProps<"p">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

export function CardContent({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("p-5 pt-0", className)}
      {...props}
    />
  );
}

export function CardFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center p-5 pt-0", className)}
      {...props}
    />
  );
}
