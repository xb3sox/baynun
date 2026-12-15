import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

interface WordmarkProps {
  /** `common:wordmark`: بَيْنُون on Arabic pages, Baynun on English ones. */
  readonly name: string;
  readonly className?: string;
}

const ARABIC = /[؀-ۿ]/;

/**
 * The brand name as outlined art (BRAND §1), never live text, so it looks the
 * same before and after the web fonts load. The script follows the name; the
 * final ن dot of the Arabic takes the mark colour. The SVG shares the mark's
 * height, so a lockup is the two side by side at one height.
 */
export const Wordmark = ({ name, className }: WordmarkProps) => {
  const Art = ARABIC.test(name) ? Icons.WordmarkAr : Icons.WordmarkEn;
  return (
    <span
      translate="no"
      className={cn("text-foreground inline-flex h-7 shrink-0", className)}
    >
      <span className="sr-only">{name}</span>
      <Art
        aria-hidden
        className="[&_[class$=accent]]:fill-primary h-full w-auto"
      />
    </span>
  );
};

/**
 * The primary horizontal lockup (BRAND §1.1): mark then wordmark. Flex order
 * follows the page direction, so the mark leads on the right in Arabic.
 */
export const Logo = ({ name, className }: WordmarkProps) => (
  <span className={cn("inline-flex h-7 items-center gap-2", className)}>
    <Icons.Logo aria-hidden className="text-primary h-full w-auto shrink-0" />
    <Wordmark name={name} className="h-full" />
  </span>
);
