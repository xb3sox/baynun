"use client";

import { useState } from "react";

import { Button } from "@workspace/ui-web/button";

import type { HostedInteractive, QuickReply } from "../lib/hosted-chat";

const CHOICE_CLASS =
  "hover:bg-accent hover:text-accent-foreground h-auto min-h-8 max-w-full text-start whitespace-normal";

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
      <div role="group" aria-label={label} className="flex flex-col gap-2">
        {interactive.items.map((item) => (
          <Button
            key={item.id}
            type="button"
            variant="outline"
            dir="auto"
            className={`${CHOICE_CLASS} w-full flex-col items-start gap-0.5 py-2`}
            onClick={() => onPick(item.label)}
          >
            <span className="font-medium">{item.label}</span>
            {item.description ? (
              <span className="text-muted-foreground text-xs font-normal">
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
        className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1"
      >
        {interactive.items.map((item) => (
          <div
            key={item.id}
            role="listitem"
            className="bg-card flex w-44 shrink-0 snap-start flex-col overflow-hidden rounded-lg border"
          >
            {item.imageUrl ? <CardImage src={item.imageUrl} /> : null}
            <Button
              type="button"
              variant="ghost"
              dir="auto"
              className={`${CHOICE_CLASS} flex-1 flex-col items-start gap-0.5 rounded-none px-3 py-2`}
              onClick={() => onPick(item.label)}
            >
              <span className="font-medium">{item.label}</span>
              {item.price ? (
                <span className="text-primary text-sm">{item.price}</span>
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
                className="text-primary border-t px-3 py-2 text-xs hover:underline"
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
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {buttons.map((button) => (
        <Button
          key={button.id}
          type="button"
          variant="outline"
          size="sm"
          dir="auto"
          className={CHOICE_CLASS}
          onClick={() => onPick(button.label)}
        >
          {button.label}
        </Button>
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
