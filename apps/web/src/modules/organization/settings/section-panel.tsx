"use client";

import {
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";

import { Bone } from "~/modules/common/states/skeletons";

import { TextBone } from "./section-tabs";

/** What a settings section is for, and its one button, above its list. */
export function PanelHead({
  children,
  action,
}: {
  /** Left out when the page's own line has said it. */
  readonly children?: React.ReactNode;
  readonly action?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-9 flex-wrap items-center justify-end gap-x-6 gap-y-3 max-md:mb-2">
      {children ? (
        <div className="text-muted-foreground min-w-0 flex-1 basis-72 text-pretty">
          {children}
        </div>
      ) : null}
      {action}
    </div>
  );
}

/** One line of text, as tall as the text it stands for. */
function LineBone({ className }: { readonly className: string }) {
  return (
    <div className="flex h-lh items-center">
      <Bone className={`h-3 max-w-full rounded-full ${className}`} />
    </div>
  );
}

const WIDTHS = ["w-32", "w-44", "w-24"] as const;

/** A settings section while it loads. */
export function PanelSkeleton({
  columns,
  cells,
  headers,
  text,
  hasAction,
  className,
}: {
  readonly columns: string;
  /** Values after the name. On a phone they stand below it. */
  readonly cells: number;
  readonly headers?: readonly string[];
  readonly text?: string;
  readonly hasAction: boolean;
  /** For rows taller than one line. */
  readonly className?: string;
}) {
  return (
    <div aria-hidden className="flex flex-col gap-3 text-sm">
      <PanelHead
        action={
          hasAction ? (
            <Bone className="h-9 w-32 rounded-md max-md:h-11 max-sm:w-full" />
          ) : null
        }
      >
        {text ? <TextBone>{text}</TextBone> : null}
      </PanelHead>
      <RecordList columns={columns} headers={headers}>
        {WIDTHS.map((width) => (
          <RecordRow key={width} className={className}>
            <LineBone className={width} />
            {Array.from({ length: cells }, (_, cell) => (
              <RecordCell key={cell} phone="below">
                <LineBone className="w-24" />
              </RecordCell>
            ))}
          </RecordRow>
        ))}
      </RecordList>
    </div>
  );
}
