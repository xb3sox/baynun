"use client";

import { useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { SourcePill } from "@workspace/ui-web/source-pill";

import { citationLabel } from "../lib/hosted-chat";
import { PILL_EDGE, SCROLLBAR } from "./hosted-layout";

import type { CitationSource } from "../lib/hosted-chat";

/** The quote may open under the last answer: bring it into the thread. */
const showOnMount = (element: HTMLElement | null) =>
  element?.scrollIntoView({ block: "nearest" });

/** Where an answer comes from. A tap opens the quote under its own answer. */
export function HostedSources({
  sources,
  selectedId,
  onSelect,
}: {
  sources: readonly CitationSource[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const { t } = useTranslation("dashboard");
  const pillRef = useRef<HTMLElement | null>(null);
  const selected = sources.find((source) => source.id === selectedId);

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {sources.map((source) => {
          const isSelected = source.id === selectedId;
          return (
            <SourcePill
              key={source.id}
              size="sm"
              name={source.sourceName ?? t("agents.citationsHeading")}
              // As light as the suggestions: only the message box has a dark edge.
              className={cn(
                PILL_EDGE,
                "border-panel-edge aria-pressed:bg-secondary",
              )}
              aria-label={citationLabel(
                source,
                (page) => t("agents.hostedCitationPage", { page }),
                t("agents.citationsHeading"),
              )}
              aria-pressed={isSelected}
              onClick={(event) => {
                pillRef.current = event.currentTarget;
                onSelect(isSelected ? null : source.id);
              }}
            />
          );
        })}
      </div>
      {selected ? (
        <figure
          key={selected.id}
          ref={showOnMount}
          className="flex max-w-[80%] items-start gap-1 border-s-2 ps-3"
        >
          <blockquote
            dir="auto"
            // A long quote scrolls, so it takes focus for keyboard users
            // (WCAG 2.1.1, axe scrollable-region-focusable), as the inbox
            // thread log does.
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className={cn(
              SCROLLBAR,
              "text-muted-foreground max-h-40 min-w-0 flex-1 overflow-y-auto py-1.5 text-sm wrap-break-word",
            )}
          >
            {selected.quotedContent}
          </blockquote>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="text-muted-foreground pointer-coarse:size-11"
            aria-label={t("agents.hostedCloseCitation")}
            onClick={() => {
              onSelect(null);
              pillRef.current?.focus();
            }}
          >
            <Icons.X aria-hidden />
          </Button>
        </figure>
      ) : null}
    </>
  );
}
