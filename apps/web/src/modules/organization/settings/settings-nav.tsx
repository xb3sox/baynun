"use client";

import { usePathname, useRouter } from "next/navigation";
import { useId } from "react";

import { cn } from "@workspace/ui";
import { tabsListVariants } from "@workspace/ui-web/tabs";

import { TurboLink } from "~/modules/common/turbo-link";

export interface SettingsSection {
  readonly id: string;
  readonly label: string;
  /** Localized href. */
  readonly href: string;
}

/**
 * The one settings sub-nav, below the page title (#292): line tabs on
 * desktop (the agent pages' style), a native select on phones. Sections come
 * from the nav config, already filtered by role on the server. The section
 * whose href is the longest prefix of the path is the current one, so a
 * sub-page keeps its section selected.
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
  const router = useRouter();
  const pathname = usePathname();
  const selectId = useId();
  const hintId = useId();
  const active = activeSection(sections, pathname);

  return (
    <nav aria-label={label} className="w-full min-w-0">
      {/* The inline end fades so a clipped tab reads as "scroll for more". */}
      <div className="hidden overflow-x-auto md:block ltr:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] rtl:[mask-image:linear-gradient(to_left,black_calc(100%-2rem),transparent)]">
        <ul
          className={cn(
            tabsListVariants({ variant: "line" }),
            "min-w-full justify-start ps-1 pe-8 pt-1",
          )}
        >
          {sections.map((section) => (
            <li key={section.id}>
              <TurboLink
                href={section.href}
                aria-current={section.id === active?.id ? "page" : undefined}
                className="text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-primary focus-visible:outline-ring flex min-h-10 items-center border-b-2 border-transparent px-3 text-sm font-medium whitespace-nowrap transition-colors duration-(--duration-micro) focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-solid"
              >
                {section.label}
              </TurboLink>
            </li>
          ))}
        </ul>
      </div>

      <div className="md:hidden">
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
          onChange={(event) => router.push(event.target.value)}
          className="border-input bg-background h-11 w-full rounded-md border px-3 text-base"
        >
          {sections.map((section) => (
            <option key={section.id} value={section.href}>
              {section.label}
            </option>
          ))}
        </select>
      </div>
    </nav>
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
