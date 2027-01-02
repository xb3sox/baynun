import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback, AvatarImage } from "@workspace/ui-web/avatar";

/** The same workspace always gets the same soft colour. */
function toneOf(name: string) {
  const sum = Array.from(name).reduce(
    (total, letter) => total + (letter.codePointAt(0) ?? 0),
    0,
  );
  return `tone-${sum % 6}`;
}

const SIZES = {
  24: "size-6 rounded-md text-xs",
  32: "size-8 rounded-lg text-sm",
  56: "size-14 rounded-[10px] text-xl",
} as const;

/**
 * A workspace's logo, or its first letter on its own soft colour. Square, so
 * it is never taken for a person. The name always stands beside it, so it is
 * hidden from screen readers.
 */
export function WorkspaceLogo({
  name,
  logo,
  size = 32,
  className,
}: {
  readonly name: string;
  readonly logo?: string | null;
  readonly size?: keyof typeof SIZES;
  readonly className?: string;
}) {
  return (
    <Avatar aria-hidden className={cn(SIZES[size], className)}>
      {/* The hairline keeps a white logo visible on a white surface. */}
      <AvatarImage
        src={logo || undefined}
        alt=""
        className="outline-foreground/10 outline-1 -outline-offset-1"
      />
      <AvatarFallback
        className={cn(
          "border-0 text-[length:inherit] leading-none font-semibold",
          toneOf(name),
        )}
      >
        {Array.from(name.trim())[0]?.toUpperCase() ?? "?"}
      </AvatarFallback>
    </Avatar>
  );
}
