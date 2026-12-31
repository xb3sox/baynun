import { cn } from "@workspace/ui";

/** One card of the admin overview: a title, then its content. */
export function HomeCard({
  id,
  title,
  className,
  children,
  ...props
}: React.ComponentProps<"section"> & { id: string; title: string }) {
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "bg-card text-card-foreground flex min-w-0 flex-col gap-4 rounded-xl border p-4 md:p-5",
        className,
      )}
      {...props}
    >
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * Five totals in two rows on a phone, each number under its name, so what
 * follows is on the first screen. Each cell draws its own lines there. Even
 * digits are for columns: here they give the 1 wide feet.
 */
export const STRIP = "max-md:divide-y-0 [&_dd]:proportional-nums";
export const STAT =
  "max-md:flex max-md:flex-col max-md:items-start max-md:gap-0.5 max-md:py-2.5 max-md:[&>dt]:grow max-md:[&>dt]:text-[0.8125rem]";
