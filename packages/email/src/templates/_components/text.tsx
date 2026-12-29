import {
  Heading as EmailHeading,
  Link as EmailLink,
  Text as EmailText,
} from "react-email";

import { cn } from "@workspace/ui";

import type { HeadingProps, LinkProps, TextProps } from "react-email";

// The `e-*` classes carry the dark colours (`layout/theme.ts`).

export const Heading = ({ className, ...props }: HeadingProps) => (
  <EmailHeading
    className={cn(
      "mt-0 mb-4 text-2xl leading-snug font-bold wrap-break-word",
      className,
    )}
    {...props}
  />
);

interface Props extends TextProps {
  /** A note: smaller, in soft ink. */
  readonly muted?: boolean;
}

export const Text = ({ className, muted, ...props }: Props) => (
  <EmailText
    className={cn(
      "my-4 wrap-break-word",
      muted ? "e-muted text-muted-foreground text-sm" : "text-base",
      className,
    )}
    {...props}
  />
);

/** A link in a note. Underlined, since it has the note's colour. */
export const Link = ({ className, ...props }: LinkProps) => (
  <EmailLink
    className={cn("e-muted text-muted-foreground underline", className)}
    {...props}
  />
);

/** The button's address to copy, for a client that blocks the button. */
export const CopyLink = ({
  url,
  label,
}: {
  readonly url: string;
  readonly label: string;
}) => (
  <>
    <Text>{label}</Text>
    <code
      dir="ltr"
      className="e-box border-border bg-muted block rounded-md border border-solid px-4 py-3 text-left font-mono text-[13px] leading-normal break-all"
    >
      {url}
    </code>
  </>
);
