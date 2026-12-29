import { cn } from "@workspace/ui";

import type { CSSProperties, ReactNode } from "react";

/**
 * Where the line is drawn (BRAND §4.4). `picture` stays side by side on
 * phones; `section` and `no-source` stack on a rail below 940 px; `inbox`
 * stacks below 1024 px.
 */
type EvidencePlace = "picture" | "section" | "no-source" | "inbox";

interface EvidenceLineProps extends Omit<
  React.ComponentProps<"div">,
  "children"
> {
  readonly place?: EvidencePlace;
  /** Amber only for a customer who is waiting. */
  readonly tone?: "primary" | "warning";
  /**
   * What the line shows, as a sentence for screen readers: the drawing itself
   * says nothing to them.
   */
  readonly relation: string;
  /** The customer's message, with `EvidenceWords` around what was saved. */
  readonly message: ReactNode;
  /** The record: a visible label, then `EvidenceLanding`. */
  readonly record: ReactNode;
  /** Inbox: other words follow the last kept one, so the line drops first. */
  readonly hasWordsAfter?: boolean;
  /** Its place in a group: each line starts 220 ms after the one before. */
  readonly index?: number;
  /** No source: the agent's reply, which the line passes. */
  readonly reply?: ReactNode;
  /** No source: how often it was asked. */
  readonly detail?: ReactNode;
  /** No source: the field for the answer and its button. */
  readonly footer?: ReactNode;
}

/**
 * The evidence line: the customer's own words, joined to the same words in
 * what the team receives. Use it only for words the product really saved,
 * never as a divider, a link style or decoration (BRAND §4.4). When nothing
 * was saved, render the message alone. Drawing: styles/evidence.css.
 */
function EvidenceLine({
  place = "section",
  tone = "primary",
  relation,
  message,
  record,
  hasWordsAfter = false,
  index = 0,
  reply,
  detail,
  footer,
  className,
  style,
  ...props
}: EvidenceLineProps) {
  const order: CSSProperties & Record<"--evidence-index", number> = {
    "--evidence-index": index,
    ...style,
  };
  return (
    <div
      data-slot="evidence-line"
      data-place={place}
      data-tone={tone}
      data-falls={hasWordsAfter ? "" : undefined}
      className={cn("evidence", className)}
      style={order}
      {...props}
    >
      <div className="evidence-message">
        {/* The bubble follows the page, the words their own direction: the
            line then always leaves on the record's side. */}
        <p className="evidence-line">
          <bdi>{message}</bdi>
        </p>
      </div>
      {reply ? <div className="evidence-reply">{reply}</div> : null}
      <div className="evidence-record">
        <span className="sr-only">{relation}</span>
        {record}
      </div>
      {/* Without a source it also joins the record to the footer. */}
      {detail || place === "no-source" ? (
        <div className="evidence-detail">{detail}</div>
      ) : null}
      {footer ? <div className="evidence-footer">{footer}</div> : null}
    </div>
  );
}

/** Words of the message that were saved, and only those. */
function EvidenceWords({
  isLead = false,
  children,
}: {
  /**
   * The opening picture on a phone: kept words on the line above the last
   * one. They turn bold there, because only the last line is underlined.
   */
  readonly isLead?: boolean;
  readonly children: ReactNode;
}) {
  return <mark data-lead={isLead ? "" : undefined}>{children}</mark>;
}

/** The same words in the record, where the line lands. */
function EvidenceLanding({
  isResult = false,
  children,
}: {
  /** A result the customer did not type, such as a name: a thin underline. */
  readonly isResult?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <p className="evidence-line">
      <mark data-reached={isResult ? "" : undefined}>
        <bdi>{children}</bdi>
      </mark>
    </p>
  );
}

export { EvidenceLanding, EvidenceLine, EvidenceWords };
export type { EvidenceLineProps, EvidencePlace };
