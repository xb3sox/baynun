import { Fragment } from "react";
import { Link } from "react-email";

import { getLanguageDirection } from "@workspace/i18n";
import { cn } from "@workspace/ui";

interface Note {
  readonly text: string;
  /** Its own number, in the column of the row's value. */
  readonly value?: string;
}

interface Fact {
  readonly label: string;
  /** Where the label leads, when it is the name of something. */
  readonly labelHref?: string;
  readonly value: string;
  /** Where the value leads, e.g. `mailto:` for an address. */
  readonly href?: string;
  /** What to compare the value with, in small letters under it. */
  readonly detail?: string;
  /** Lines under the row, whose label is then the name of something. */
  readonly notes?: readonly Note[];
}

interface FactsProps {
  /** The email's language: the values stand at its end side. */
  readonly locale: string;
  readonly items: readonly Fact[];
}

/** Longer than a date with its time, a value (a device, a plan) may wrap. */
const ONE_LINE = 24;

/**
 * Amounts, plans and dates, each on its own row. The text version of an email
 * writes a row as "Label: value (detail)" and a note as "Text (value)"
 * (`TEXT_OPTIONS` in `templates/index.ts`).
 */
export const Facts = ({ locale, items }: FactsProps) => {
  const dir = getLanguageDirection(locale);
  const isRtl = dir === "rtl";
  // Mail clients know no logical sides, so the end is named.
  const end = isRtl ? "left" : "right";
  const atEnd = isRtl ? "pr-4 text-left" : "pl-4 text-right";

  return (
    <table
      role="presentation"
      dir={dir}
      width="100%"
      cellPadding="0"
      cellSpacing="0"
      border={0}
      className="e-rule border-border mt-1 mb-5 border-0 border-b border-solid"
    >
      <tbody>
        {items.map((item, index) => {
          const { label, labelHref, value, href, detail, notes = [] } = item;
          const hasNotes = notes.length > 0;
          const cell = cn(
            "e-rule border-border text-md border-0 border-t border-solid pt-2.5 align-top",
            hasNotes ? "pb-0.5" : "pb-2.5",
          );

          return (
            <Fragment key={`${index}-${label}`}>
              <tr data-fact={hasNotes ? "group" : "line"}>
                <td
                  data-fact-label
                  className={cn(
                    cell,
                    // A name may break anywhere, a label only between words.
                    hasNotes
                      ? "font-medium"
                      : "e-muted text-muted-foreground break-normal",
                  )}
                >
                  {labelHref ? (
                    <Link
                      href={labelHref}
                      className="e-ink text-foreground underline"
                    >
                      {label}
                    </Link>
                  ) : (
                    label
                  )}
                </td>
                <td
                  data-fact-value
                  align={end}
                  className={cn(
                    cell,
                    "font-medium",
                    atEnd,
                    value.length <= ONE_LINE && "whitespace-nowrap",
                  )}
                >
                  {href ? (
                    <Link
                      href={href}
                      dir="ltr"
                      className="e-ink text-foreground underline"
                    >
                      {value}
                    </Link>
                  ) : (
                    value
                  )}
                  {detail && (
                    <>
                      {" "}
                      <span
                        data-fact-detail
                        className="e-muted text-muted-foreground block text-sm font-normal"
                      >
                        {detail}
                      </span>
                    </>
                  )}
                </td>
              </tr>
              {notes.map((note, line) => {
                const small = cn(
                  "e-muted text-muted-foreground align-top text-sm",
                  line === notes.length - 1 && "pb-2.5",
                );

                return (
                  <tr key={note.text} data-fact="note">
                    <td
                      data-fact-note
                      colSpan={note.value ? 1 : 2}
                      className={small}
                    >
                      {note.text}
                    </td>
                    {note.value && (
                      <td
                        data-fact-note-value
                        align={end}
                        className={cn(small, atEnd, "whitespace-nowrap")}
                      >
                        {note.value}
                      </td>
                    )}
                  </tr>
                );
              })}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
};
