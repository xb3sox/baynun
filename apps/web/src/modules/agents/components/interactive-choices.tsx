"use client";

import { useState } from "react";

import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";

import { ReplyChip } from "./follow-up-chips";
import { SCROLLBAR } from "./hosted-layout";

import type { HostedInteractive, QuickReply } from "../lib/hosted-chat";

// A choice stays neutral: the business's colour only fills the main button.
const CHOICE_CLASS = "h-auto max-w-full text-start whitespace-normal";

/**
 * A reply's choices under the newest message (issues #494, #510): quick
 * reply buttons, or the AI's list or product cards in their place. A tap
 * sends the label as the visitor's message; a card's link opens its page.
 * Every text picks its own direction (`dir="auto"`); layout uses logical
 * sides, so the page's RTL or LTR direction lays the choices out.
 */
export function InteractiveChoices({
  label,
  viewLabel,
  buttons,
  interactive,
  onPick,
}: {
  label: string;
  viewLabel: string;
  buttons: readonly QuickReply[];
  interactive: HostedInteractive | null;
  onPick: (text: string) => void;
}) {
  if (interactive?.type === "list") {
    return (
      <div
        role="group"
        aria-label={label}
        className="flex w-full max-w-md flex-col divide-y overflow-hidden rounded-lg border"
      >
        {interactive.items.map((item) => (
          <Button
            key={item.id}
            type="button"
            variant="ghost"
            dir="auto"
            className={`${CHOICE_CLASS} min-h-11 w-full flex-col items-start gap-0.5 rounded-none px-3.5 py-2.5 focus-visible:-outline-offset-2 active:scale-100`}
            onClick={() => onPick(item.label)}
          >
            <span className="font-medium">{item.label}</span>
            {item.description ? (
              <span className="text-muted-foreground text-sm font-normal">
                {item.description}
              </span>
            ) : null}
          </Button>
        ))}
      </div>
    );
  }
  if (interactive?.type === "cards") {
    return (
      <div
        role="list"
        aria-label={label}
        // On a phone the cards slide from edge to edge of the screen.
        className={cn(
          SCROLLBAR,
          "-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:scroll-px-0 sm:px-0",
        )}
      >
        {interactive.items.map((item) => (
          <div
            key={item.id}
            role="listitem"
            className="bg-card flex w-48 shrink-0 snap-start flex-col overflow-hidden rounded-lg border"
          >
            {item.imageUrl ? <CardImage src={item.imageUrl} /> : null}
            <Button
              type="button"
              variant="ghost"
              dir="auto"
              className={`${CHOICE_CLASS} min-h-11 flex-1 flex-col items-start justify-start gap-0.5 rounded-none px-3 py-2.5 focus-visible:-outline-offset-2 active:scale-100`}
              onClick={() => onPick(item.label)}
            >
              <span className="font-medium">{item.label}</span>
              {item.price ? (
                <span className="text-sm font-semibold">{item.price}</span>
              ) : null}
              {item.description ? (
                <span className="text-muted-foreground text-xs font-normal">
                  {item.description}
                </span>
              ) : null}
            </Button>
            {item.url ? (
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${viewLabel}: ${item.label}`}
                className="focus-visible:outline-ring inline-flex min-h-9 items-center border-bs px-3 py-2 text-sm underline underline-offset-2 outline-none hover:no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid pointer-coarse:min-h-11"
              >
                {viewLabel}
              </a>
            ) : null}
          </div>
        ))}
      </div>
    );
  }
  if (buttons.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-wrap justify-end gap-2"
    >
      {buttons.map((button) => (
        <ReplyChip key={button.id} onClick={() => onPick(button.label)}>
          {button.label}
        </ReplyChip>
      ))}
    </div>
  );
}

/**
 * A card's image. Decorative: the title under it names the product. Remote
 * images from the business's own pages, not optimized here; one that does
 * not load (gone, or refused) is removed, not shown broken.
 */
function CardImage({ src }: { src: string }) {
  const [hasFailed, setHasFailed] = useState(false);
  if (hasFailed) return null;
  return (
    // oxlint-disable-next-line nextjs/no-img-element
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      className="bg-muted h-28 w-full object-cover"
      onError={() => setHasFailed(true)}
    />
  );
}
