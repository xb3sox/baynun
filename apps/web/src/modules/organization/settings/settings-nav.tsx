"use client";

import { usePathname } from "next/navigation";
import { useId, useRef } from "react";

import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { TurboLink } from "~/modules/common/turbo-link";

export interface SettingsSection {
  readonly id: string;
  readonly label: string;
  /** Localized href. */
  readonly href: string;
  /** A little space before it: the sections come in small groups. */
  readonly isGroupStart?: boolean;
}

/**
 * The one settings sub-nav: a list beside the page, or a native select above
 * the title where there is no room for it (see `SettingsFrame`). Sections
 * come from the nav config, already filtered by role on the server. The
 * section whose href is the longest prefix of the path is the current one, so
 * a sub-page keeps its section selected.
 */
export function SettingsNav({
  label,
  hint,
  sections,
}: {
  label: string;
  /** Read before the select: choosing a section opens it. */
  hint: string;
  sections: readonly SettingsSection[];
}) {
  const pathname = usePathname();
  const listRef = useRef<HTMLUListElement>(null);
  const selectId = useId();
  const hintId = useId();
  const active = activeSection(sections, pathname);

  return (
    <nav aria-label={label} className="w-full min-w-0">
      <ul
        ref={listRef}
        className="hidden flex-col gap-0.5 @4xl/settings:-mt-0.5 @4xl/settings:flex"
      >
        {sections.map((section) => (
          <li
            key={section.id}
            className={cn(section.isGroupStart && "not-first:mt-3")}
          >
            <TurboLink
              href={section.href}
              aria-current={section.id === active?.id ? "page" : undefined}
              className="text-muted-foreground hover:bg-secondary hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground focus-visible:outline-ring flex min-h-9 items-center rounded-lg px-3 text-sm transition-colors duration-(--duration-micro) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid aria-[current=page]:font-medium motion-reduce:transition-none"
            >
              {section.label}
            </TurboLink>
          </li>
        ))}
      </ul>

      <div className="relative sm:max-w-xs @4xl/settings:hidden">
        <label htmlFor={selectId} className="sr-only">
          {label}
        </label>
        <p id={hintId} className="sr-only">
          {hint}
        </p>
        <select
          id={selectId}
          aria-describedby={hintId}
          value={active?.href ?? ""}
          // Follows the section's own link, so a page with unsaved changes
          // asks first, as it does for every other link.
          onChange={(event) => {
            const links = listRef.current?.querySelectorAll("a");
            links?.item(event.target.selectedIndex)?.click();
          }}
          className="border-input bg-card focus-visible:outline-ring h-11 w-full cursor-pointer appearance-none rounded-md border ps-3 pe-10 text-base font-medium outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid md:h-9 md:text-sm"
        >
          {sections.map((section) => (
            <option key={section.id} value={section.href}>
              {section.label}
            </option>
          ))}
        </select>
        <Icons.ChevronDown
          aria-hidden
          className="text-muted-foreground pointer-events-none absolute end-3 top-1/2 size-4 -translate-y-1/2"
        />
      </div>
    </nav>
  );
}

const SKELETON_WIDTHS = ["w-20", "w-12", "w-16", "w-24"] as const;

/** Holds the room of the list, or of the select, while the role loads. */
export function SettingsNavSkeleton() {
  return (
    <div aria-hidden>
      <div className="hidden flex-col gap-0.5 @4xl/settings:-mt-0.5 @4xl/settings:flex">
        {SKELETON_WIDTHS.map((width) => (
          <div key={width} className="flex h-9 items-center px-3">
            <Skeleton className={cn("h-3 rounded-full", width)} />
          </div>
        ))}
      </div>
      <Skeleton className="h-11 w-full rounded-md sm:max-w-xs md:h-9 @4xl/settings:hidden" />
    </div>
  );
}

export function activeSection(
  sections: readonly SettingsSection[],
  pathname: string,
): SettingsSection | undefined {
  const path = pathname.replace(/\/$/, "");
  const matches = sections.filter(
    (section) => path === section.href || path.startsWith(`${section.href}/`),
  );
  return (
    matches.sort((a, b) => b.href.length - a.href.length)[0] ?? sections[0]
  );
}
