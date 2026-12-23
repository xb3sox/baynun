import { helpCenterPath } from "@workspace/shared/utils";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink } from "~/modules/common/turbo-link";

import type { HelpCenter } from "@workspace/api/schema";

type HelpItem = Pick<HelpCenter["articles"][number], "slug" | "title" | "kind">;

/** Published items (or search results) as links to their pages. */
export function HelpItemList({
  workspaceSlug,
  items,
  kindLabel,
}: {
  workspaceSlug: string;
  items: readonly (HelpItem & { excerpt?: string })[];
  kindLabel: (kind: HelpItem["kind"]) => string;
}) {
  return (
    <ul className="divide-y rounded-lg border">
      {items.map((item) => {
        const Icon =
          item.kind === "qa" ? Icons.MessageCircleQuestion : Icons.FileText;
        return (
          <li key={item.slug}>
            <TurboLink
              href={helpCenterPath(workspaceSlug, item.slug)}
              className="hover:bg-muted/50 focus-visible:outline-ring flex items-start gap-3 p-4 focus-visible:outline-2 focus-visible:-outline-offset-2"
            >
              <Icon
                aria-hidden
                className="text-muted-foreground mt-0.5 size-4 shrink-0"
              />
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-medium wrap-anywhere" dir="auto">
                  {item.title}
                </span>
                <span className="text-muted-foreground text-xs">
                  {kindLabel(item.kind)}
                </span>
                {item.excerpt && (
                  <span
                    className="text-muted-foreground text-sm break-words"
                    dir="auto"
                  >
                    {item.excerpt}
                  </span>
                )}
              </span>
            </TurboLink>
          </li>
        );
      })}
    </ul>
  );
}
