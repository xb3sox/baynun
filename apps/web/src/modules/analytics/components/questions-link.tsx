import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui-web/popover";

import { TurboLink } from "~/modules/common/turbo-link";

/** A finger gets 44 px around the line of text. */
const LINK =
  "text-primary focus-visible:outline-ring relative inline-flex w-fit items-center gap-1 rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid max-md:after:absolute max-md:after:-inset-x-2 max-md:after:-inset-y-3.5";

/**
 * From the number of unanswered questions to the questions. Each agent has
 * its own list, so with several of them the person picks one first.
 */
export function QuestionsLink({
  label,
  agents,
  href,
}: {
  label: string;
  agents: readonly { id: string; name: string }[];
  href: (agentId: string) => string;
}) {
  const [first, ...others] = agents;
  if (!first) return null;
  if (others.length === 0) {
    return (
      <TurboLink href={href(first.id)} className={LINK}>
        {label}
      </TurboLink>
    );
  }
  return (
    <Popover>
      <PopoverTrigger className={cn(LINK, "cursor-pointer")}>
        {label}
        <Icons.ChevronDown aria-hidden className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={label}
        className="max-h-72 w-64 overflow-y-auto p-1"
      >
        <ul>
          {agents.map(({ id, name }) => (
            <li key={id}>
              <TurboLink
                href={href(id)}
                className="hover:bg-accent focus-visible:outline-ring flex min-h-9 items-center rounded-md px-2 py-1.5 text-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid max-md:min-h-11"
              >
                <bdi className="min-w-0 wrap-anywhere">{name}</bdi>
              </TurboLink>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
