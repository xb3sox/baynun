import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { PersonAvatar } from "~/modules/common/records/person-avatar";
import { TurboLink } from "~/modules/common/turbo-link";

import { formatCount } from "../lib/format";
import { moreOf, PHONE_ROWS } from "../lib/needs-you";

import type { NeedsYouGroup, NeedsYouItem } from "../lib/needs-you";
import type { T } from "./overview-parts";

const FOCUS =
  "focus-visible:outline-ring outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid";

/**
 * Who and what waits for a person, in one list (#291). Every row opens the
 * record it names. On a quiet day it is one line.
 */
export function NeedsYou({
  t,
  groups,
  locale,
}: {
  t: T;
  groups: readonly NeedsYouGroup[];
  locale: string;
}) {
  return (
    <section
      data-testid="home-needs-you"
      aria-labelledby="home-needs-you-title"
      className="bg-card text-card-foreground min-w-0 overflow-hidden rounded-xl border"
    >
      {/* Seen people read it under "Home" already. */}
      <h2 id="home-needs-you-title" className="sr-only">
        {t("home.attention.title")}
      </h2>
      {groups.length === 0 ? (
        <p
          data-testid="home-needs-you-empty"
          className="flex items-center gap-2.5 px-4 py-4 text-sm md:px-5"
        >
          <Icons.CircleCheck
            aria-hidden
            className="text-success size-4 shrink-0"
          />
          {t("home.attention.empty")}
        </p>
      ) : (
        <div className="divide-border divide-y">
          {groups.map((group) => (
            <Group key={group.id} t={t} group={group} locale={locale} />
          ))}
        </div>
      )}
    </section>
  );
}

function Group({
  t,
  group,
  locale,
}: {
  t: T;
  group: NeedsYouGroup;
  locale: string;
}) {
  const { seeAll, hidden } = moreOf(group);
  const titleId = `needs-you-${group.id}`;
  const seeAllId = `${titleId}-all`;
  return (
    <section
      data-group={group.id}
      aria-labelledby={titleId}
      className="flex min-w-0 flex-col pb-2"
    >
      <div className="flex min-h-11 items-center gap-3 px-4 pt-1 md:px-5">
        <h3
          id={titleId}
          className="flex min-w-0 items-center gap-2 text-sm font-semibold"
        >
          {group.isFailure ? (
            <Icons.TriangleAlert
              aria-hidden
              className="text-warning size-4 shrink-0"
            />
          ) : null}
          <span className="min-w-0">{group.title}</span>
          <span className="text-muted-foreground font-normal tabular-nums">
            {formatCount(group.count, locale)}
          </span>
        </h3>
        {group.page && seeAll ? (
          <TurboLink
            id={seeAllId}
            href={group.page}
            aria-labelledby={`${seeAllId} ${titleId}`}
            className={cn(
              FOCUS,
              "text-muted-foreground hover:text-foreground ms-auto -me-2 flex min-h-9 shrink-0 items-center gap-1 rounded-md px-2 text-[0.8125rem] font-medium whitespace-nowrap transition-colors max-md:min-h-11",
              seeAll === "phone" && "md:hidden",
            )}
          >
            {t("home.attention.seeAll", {
              n: formatCount(group.count, locale),
            })}
            <Icons.ChevronRight
              aria-hidden
              className="size-3.5 rtl:-scale-x-100"
            />
          </TurboLink>
        ) : null}
      </div>
      <ul className="flex flex-col">
        {group.items.map((item, index) => (
          <li
            key={item.key}
            // Without a page of its own a group keeps every row on a phone.
            className={cn(group.page && index >= PHONE_ROWS && "max-md:hidden")}
          >
            <Row item={item} isPerson={group.isPeople} />
          </li>
        ))}
        {hidden > 0 ? (
          <li className="text-muted-foreground px-4 py-2 text-[0.8125rem] md:px-5">
            {t("home.attention.more", { n: formatCount(hidden, locale) })}
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function Row({
  item,
  isPerson = false,
}: {
  item: NeedsYouItem;
  isPerson?: boolean;
}) {
  return (
    <TurboLink
      href={item.href}
      className={cn(
        FOCUS,
        "hover:bg-muted/50 flex min-h-12 min-w-0 items-center gap-3 px-4 py-1.5 text-sm transition-colors md:px-5",
      )}
    >
      {isPerson ? <PersonAvatar name={item.label} size="sm" /> : null}
      <span className="flex min-w-0 flex-1 flex-col md:flex-row md:items-baseline md:gap-3">
        {/* On the clipped box itself: a Latin name on an Arabic page clips at
            its own end, not its start. */}
        <bdi
          dir="auto"
          className={cn(
            "min-w-0 truncate font-medium ltr:text-left rtl:text-right",
            item.meta && "md:max-w-[60%] md:shrink-0",
          )}
        >
          {item.label}
        </bdi>
        {item.meta ? (
          <bdi
            dir="auto"
            className="text-muted-foreground min-w-0 truncate max-md:text-[0.8125rem] ltr:text-left rtl:text-right"
          >
            {item.meta}
          </bdi>
        ) : null}
      </span>
      {item.time ? (
        <time
          dateTime={item.time.iso}
          className={cn(
            "shrink-0 text-[0.8125rem] tabular-nums",
            item.time.isLate
              ? "text-warning font-medium"
              : "text-muted-foreground",
          )}
        >
          {item.time.text}
        </time>
      ) : null}
    </TurboLink>
  );
}
