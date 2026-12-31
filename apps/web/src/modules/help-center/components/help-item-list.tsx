import { helpCenterPath } from "@workspace/shared/utils";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink } from "~/modules/common/turbo-link";

import type { HelpCenter } from "@workspace/api/schema";

type HelpItem = Pick<HelpCenter["articles"][number], "slug" | "title" | "kind">;

interface HelpItemListProps {
  readonly workspaceSlug: string;
  readonly items: readonly (HelpItem & { excerpt?: string })[];
  /** Beside a set of questions; an article needs no name for what it is. */
  readonly qaLabel: string;
}

/** Published items (or search results) as links to their pages. */
export const HelpItemList = ({
  workspaceSlug,
  items,
  qaLabel,
}: HelpItemListProps) => (
  <ul className="divide-y">
    {items.map((item) => (
      <li key={item.slug}>
        <TurboLink
          href={helpCenterPath(workspaceSlug, item.slug)}
          className="group focus-visible:outline-ring flex min-h-12 items-center gap-3 rounded-sm py-3 focus-visible:outline-2"
        >
          <span className="flex min-w-0 flex-1 flex-col items-start gap-x-4 gap-y-0.5 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
            <span
              className="min-w-0 font-medium wrap-anywhere underline-offset-4 group-hover:underline"
              dir="auto"
            >
              {item.title}
            </span>
            {item.kind === "qa" ? (
              <span className="text-muted-foreground text-xs">{qaLabel}</span>
            ) : null}
            {item.excerpt ? (
              <span
                className="text-muted-foreground line-clamp-2 basis-full text-sm wrap-anywhere"
                dir="auto"
              >
                {item.excerpt}
              </span>
            ) : null}
          </span>
          <Icons.ChevronRight
            aria-hidden
            className="text-muted-foreground size-4 shrink-0 rtl:-scale-x-100"
          />
        </TurboLink>
      </li>
    ))}
  </ul>
);
