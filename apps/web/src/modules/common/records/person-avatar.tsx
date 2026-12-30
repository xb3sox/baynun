import { cn } from "@workspace/ui";
import { Avatar, AvatarBadge, AvatarFallback } from "@workspace/ui-web/avatar";

/** The same person always gets the same soft colour. */
function toneOf(name: string) {
  const sum = Array.from(name).reduce(
    (total, letter) => total + (letter.codePointAt(0) ?? 0),
    0,
  );
  return `tone-${sum % 6}`;
}

const SIZES = {
  sm: "size-7 text-xs",
  default: "size-9 text-sm",
  lg: "size-11 text-base",
} as const;

/**
 * A customer's initial on their own soft colour, in lists, panels and Home.
 * The name always stands beside it, so it is hidden from screen readers.
 */
export function PersonAvatar({
  name,
  size = "default",
  channelIcon,
  className,
}: {
  name: string;
  size?: keyof typeof SIZES;
  /** The channel they write on, in the corner. */
  channelIcon?: React.ReactNode;
  className?: string;
}) {
  return (
    <Avatar aria-hidden className={cn(SIZES[size], className)}>
      <AvatarFallback
        className={cn(
          "border-0 text-[length:inherit] font-semibold",
          toneOf(name),
        )}
      >
        {Array.from(name.trim())[0]?.toUpperCase() ?? "?"}
      </AvatarFallback>
      {channelIcon ? (
        <AvatarBadge tone="neutral">{channelIcon}</AvatarBadge>
      ) : null}
    </Avatar>
  );
}
