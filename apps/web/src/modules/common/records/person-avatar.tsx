import { cn } from "@workspace/ui";
import { Avatar, AvatarBadge, AvatarFallback } from "@workspace/ui-web/avatar";
import { Icons } from "@workspace/ui-web/icons";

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
  xl: "size-14 text-xl",
} as const;

/** Letters with a tail or a bowl under the line: centred, they look low. */
const LOW_LETTER = /[بجحخرزسشصضعغقمنوي]/;

/**
 * A customer's first letter on their own soft colour, in lists, panels and Home.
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
  // Some are known only by their number: then a figure, not a plus sign.
  const initial = /\p{L}/u.exec(name)?.[0];
  return (
    <Avatar aria-hidden className={cn(SIZES[size], className)}>
      <AvatarFallback
        className={cn(
          "border-0 text-[length:inherit] font-semibold",
          toneOf(name),
          initial && LOW_LETTER.test(initial) && "pb-[0.35em]",
        )}
      >
        {initial?.toUpperCase() ?? <Icons.UserRound className="size-[1.2em]" />}
      </AvatarFallback>
      {channelIcon ? (
        <AvatarBadge tone="neutral">{channelIcon}</AvatarBadge>
      ) : null}
    </Avatar>
  );
}
