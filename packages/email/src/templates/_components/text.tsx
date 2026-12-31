import { Fragment } from "react";
import {
  Heading as EmailHeading,
  Link as EmailLink,
  Section,
  Text as EmailText,
} from "react-email";

import { cn } from "@workspace/ui";

import { textDirection, withoutOverrides } from "../../utils/personal";

import type { HeadingProps, LinkProps, TextProps } from "react-email";

// The `e-*` classes carry the dark colours (`layout/theme.ts`).

// Sizes and the heading weight follow the email's direction (same file).

interface MessageProps {
  readonly children: string;
  /** In a grey box: the one thing the email is about. */
  readonly boxed?: boolean;
  readonly className?: string;
}

interface Props extends TextProps {
  /** A note: smaller, in soft ink. */
  readonly muted?: boolean;
}

/** A name in Latin letters, with the marks `personal` puts around it. */
const LATIN_NAME = /(\u2068[^\p{L}\u2069]*\p{Script=Latin}[^\u2069]*\u2069)/u;

/**
 * A title. Arabic ones are bold, and a Latin name in them is semibold like a
 * Latin title: Windows draws bold Latin heavier than the Arabic beside it.
 */
export const Heading = ({
  children,
  className,
  as = "h1",
  ...props
}: HeadingProps & { readonly children: string }) => (
  <EmailHeading
    as={as}
    className={cn(
      "font-heading m-0 mb-3",
      as === "h1" ? "text-2xl text-balance" : "text-base",
      className,
    )}
    {...props}
  >
    {textDirection(children) === "rtl"
      ? children.split(LATIN_NAME).map((part, index) =>
          index % 2 ? (
            <span key={index} className="font-semibold">
              {part}
            </span>
          ) : (
            part
          ),
        )
      : children}
  </EmailHeading>
);

export const Text = ({ className, muted, ...props }: Props) => (
  <EmailText
    className={cn(
      "m-0 mb-4",
      muted ? "e-muted text-muted-foreground text-sm" : "text-base",
      className,
    )}
    {...props}
  />
);

/**
 * What a person wrote, with their own line breaks. It stands on one side, and
 * every line reads its own way: an English one keeps its full stop at its end,
 * also under an Arabic one.
 */
export const Message = ({ children, boxed, className }: MessageProps) => {
  const text = withoutOverrides(children);
  const dir = textDirection(text);
  const side = dir === "rtl" ? "right" : "left";

  return (
    // A table, whose cell takes the padding: Outlook gives a `<div>` none.
    <Section
      className={cn(
        "mb-4",
        boxed && "e-box bg-muted rounded-lg px-4 py-3",
        className,
      )}
    >
      <div
        data-message
        dir={dir}
        className="text-base"
        style={dir && { textAlign: side }}
      >
        {text.split(/\r?\n/).map((line, index) => (
          <div key={index} dir={textDirection(line)}>
            {line || "\u00a0"}
          </div>
        ))}
      </div>
    </Section>
  );
};

/** A link in a note. Underlined, since it has the note's colour. */
export const Link = ({ className, ...props }: LinkProps) => (
  <EmailLink
    className={cn("e-muted text-muted-foreground underline", className)}
    // Lower than the dots and vowel marks of Arabic letters, which break it.
    style={{ textUnderlinePosition: "under" }}
    {...props}
  />
);

/** A long address parts after these, never inside a word that fits. */
const ADDRESS_PARTS = /(?<=[/?&])(?![/?&])/;

/**
 * The button's address to copy, for a client that blocks the button. It is the
 * card's last line: few need it, and it is long. Already a link: some clients
 * make one of any address, and could stop where it parts.
 */
export const CopyLink = ({
  url,
  label,
}: {
  readonly url: string;
  readonly label: string;
}) => (
  <>
    <Text muted className="mb-1">
      {label}
    </Text>
    <Text
      muted
      dir="ltr"
      // Read left to right, and under its label.
      className={cn(
        "text-[13px] leading-[20px]",
        textDirection(label) === "rtl" ? "text-right" : "text-left",
      )}
    >
      <EmailLink
        href={url}
        className="e-muted text-muted-foreground no-underline"
      >
        {url.split(ADDRESS_PARTS).map((part, index) => (
          <Fragment key={index}>
            {index > 0 && <wbr />}
            {part}
          </Fragment>
        ))}
      </EmailLink>
    </Text>
  </>
);
