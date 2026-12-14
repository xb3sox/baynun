import { cn } from "@workspace/ui";

interface WordmarkProps {
  /** `common:wordmark`: بَيْنُون on Arabic pages, Baynun on English ones. */
  readonly name: string;
  readonly className?: string;
}

/**
 * The brand name set as text in the display face (BRAND §1, §6), so Arabic
 * pages show بَيْنُون rather than the Latin `LogoText` SVG.
 */
export const Wordmark = ({ name, className }: WordmarkProps) => (
  <span
    translate="no"
    className={cn(
      "text-foreground font-(family-name:--heading-face) text-xl leading-none font-bold",
      className,
    )}
  >
    {name}
  </span>
);
