"use client";

import { DetailRow } from "@workspace/ui-web/detail-list";

import { CopyValue } from "~/modules/common/records/copy-value";

/** A phone or an email among the other facts: label, value, copy. */
export function ContactValueRow({
  label,
  value,
  children,
}: {
  /** Also names what is copied, e.g. "Phone". */
  label: string;
  value: string;
  /** How far to trust it, under the value. */
  children?: React.ReactNode;
}) {
  return (
    <DetailRow label={label}>
      {/* The copy buttons of these rows stand under each other. */}
      <div
        title={value}
        className="-my-1 max-md:-my-2.5 [&_bdi]:break-normal [&_bdi]:wrap-anywhere [&>span]:flex [&>span]:justify-between [&>span>button]:-me-2 max-md:[&>span>button]:-me-3.5"
      >
        <CopyValue value={value} label={label} />
      </div>
      {children}
    </DetailRow>
  );
}
