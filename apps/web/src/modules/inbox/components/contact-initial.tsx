import { cn } from "@workspace/ui";
import { Avatar, AvatarFallback } from "@workspace/ui-web/avatar";

/** The same person always gets the same soft colour. */
function toneOf(name: string) {
  const sum = Array.from(name).reduce(
    (total, letter) => total + (letter.codePointAt(0) ?? 0),
    0,
  );
  return `tone-${sum % 6}`;
}

/** The contact's initial on a square-ish indigo tile (Mirsal #271), shared by
 * the list rows and the contact panel. */
export function ContactInitial({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <Avatar className={cn("size-9", className)}>
      <AvatarFallback
        className={cn("border-0 text-sm font-semibold", toneOf(name))}
      >
        {Array.from(name)[0]?.toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
