"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";

interface SortItem {
  readonly id: string;
  readonly label: string;
  readonly sorted: "asc" | "desc" | false;
  readonly onSelect: () => void;
}

/** Sorting where a list has no column titles to tap. */
export function SortMenu({ items }: { items: readonly SortItem[] }) {
  const { t } = useTranslation("admin");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="outline" size="icon" aria-label={t("list.sort")} />
        }
      >
        <Icons.ArrowUpDown aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {items.map(({ id, label, sorted, onSelect }) => {
          const Arrow = sorted === "desc" ? Icons.ArrowDown : Icons.ArrowUp;
          return (
            <DropdownMenuItem key={id} onClick={onSelect}>
              {label}
              {sorted ? <Arrow aria-hidden className="ms-auto" /> : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
