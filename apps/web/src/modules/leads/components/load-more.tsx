"use client";

import { useEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";

import type { UseInfiniteQueryResult } from "@tanstack/react-query";

const findLead = (index: number) =>
  document
    .querySelectorAll("[data-lead-id]")
    .item(index)
    ?.querySelector<HTMLElement>("a");

/**
 * The next page of a list, of leads unless told otherwise. The button goes away with the last one: a press from
 * the keyboard then goes on to the first new row, not back to the top.
 */
export function LoadMore({
  query,
  shown,
  errorTitle,
  findRow = findLead,
}: {
  query: Pick<
    UseInfiniteQueryResult,
    | "fetchNextPage"
    | "hasNextPage"
    | "isFetchingNextPage"
    | "isFetchNextPageError"
  >;
  /** How many rows stand above it. */
  shown: number;
  /** What could not be loaded, when these are not leads. */
  errorTitle?: string;
  /** What takes the focus for the row at this place in the list. */
  findRow?: (index: number) => HTMLElement | null | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError } = query;
  const firstNew = useRef<number>(undefined);
  useEffect(() => {
    if (isFetchingNextPage || firstNew.current === undefined) return;
    const row = findRow(firstNew.current);
    firstNew.current = undefined;
    // The button took the focus with it. Moved on meanwhile: leave it there.
    if (!hasNextPage && document.activeElement === document.body) {
      row?.focus();
    }
  }, [hasNextPage, isFetchingNextPage, findRow]);

  return (
    <>
      {isFetchNextPageError ? (
        <div role="alert" className="text-center text-sm">
          <p className="font-medium">{errorTitle ?? t("leads.listError")}</p>
          <p className="text-muted-foreground">{t("loadError.fix")}</p>
        </div>
      ) : null}
      {hasNextPage ? (
        <Button
          variant="outline"
          className="self-center"
          disabled={isFetchingNextPage}
          focusableWhenDisabled
          onClick={(event) => {
            // Zero clicks: the keyboard pressed it.
            if (event.detail === 0) firstNew.current = shown;
            void query.fetchNextPage();
          }}
        >
          {isFetchingNextPage ? <Spinner aria-hidden /> : null}
          {isFetchingNextPage
            ? t("records.loadingMore")
            : isFetchNextPageError
              ? t("records.retry")
              : t("records.loadMore")}
        </Button>
      ) : null}
    </>
  );
}
