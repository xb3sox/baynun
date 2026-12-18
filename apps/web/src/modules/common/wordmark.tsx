import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

interface WordmarkProps {
  /** `common:wordmark`: بَيْنُون on Arabic pages, Baynun on English ones. */
  readonly name: string;
  readonly className?: string;
}

const ARABIC = /[؀-ۿ]/;
// Arabic vowel marks (U+064B to U+065F, U+0670): the logo drops them (BRAND §1.1).
const HARAKAT = /[ً-ٰٟ]/g;

/**
 * The brand name as live text in the display face (BRAND §1.1): Albert Sans
 * 600, lowercase, for Latin; IBM Plex Sans Arabic 600 without harakat for
 * Arabic. The fonts load with the app shell, so this is app UI only; static
 * files never carry the name as text. The accessible name is `name` itself.
 */
export const Wordmark = ({ name, className }: WordmarkProps) => {
  const isArabic = ARABIC.test(name);
  return (
    <span
      translate="no"
      className={cn(
        "text-foreground font-heading inline-flex h-7 shrink-0 items-center text-xl leading-none font-semibold",
        !isArabic && "lowercase",
        className,
      )}
    >
      <span className="sr-only">{name}</span>
      <span aria-hidden>{isArabic ? name.replace(HARAKAT, "") : name}</span>
    </span>
  );
};

/**
 * The primary horizontal lockup (BRAND §1.1): mark then wordmark. Flex order
 * follows the page direction, so the mark leads on the right in Arabic.
 */
export const Logo = ({ name, className }: WordmarkProps) => (
  <span className={cn("inline-flex h-7 items-center gap-2", className)}>
    <Icons.Logo
      aria-hidden
      className="text-foreground h-full w-auto shrink-0"
    />
    <Wordmark name={name} className="h-full" />
  </span>
);
