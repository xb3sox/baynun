/**
 * Server-safe pieces shared by the Analytics sections: channel names, the
 * insight card and the bar list.
 */
import { Card, CardContent, CardHeader } from "@workspace/ui-web/card";

import { formatCount, formatShare } from "~/modules/overview/lib/format";

import type { ReactNode } from "react";
import type { T } from "~/modules/overview/components/overview-parts";

/** The translation key of each conversation channel's name. */
export const CHANNEL_LABELS = {
  widget: "inbox.channels.widget",
  hosted: "inbox.channels.hosted",
  api: "inbox.channels.api",
  whatsapp: "inbox.channels.whatsapp",
  telegram: "inbox.channels.telegram",
  messenger: "inbox.channels.messenger",
  instagram: "inbox.channels.instagram",
  email: "inbox.channels.email",
  chatwoot: "inbox.channels.chatwoot",
  voice: "inbox.channels.voice",
  playground: "inbox.channels.playground",
} as const;

export function InsightCard({
  title,
  count,
  children,
}: {
  title: string;
  count?: string;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row items-baseline justify-between gap-2 space-y-0 p-4 sm:p-5">
        <h3 className="font-semibold">{title}</h3>
        {count && <span className="text-sm tabular-nums">{count}</span>}
      </CardHeader>
      <CardContent className="px-4 pb-4 sm:px-5 sm:pb-5">
        {children}
      </CardContent>
    </Card>
  );
}

/** Labelled counts with a share and a plain bar (as the channels card). */
export function BarList({
  items,
  total,
  locale,
  t,
}: {
  items: { key: string; label: string; value: number; bar: string }[];
  total: number;
  locale: string;
  t: T;
}) {
  const largest = Math.max(0, ...items.map((item) => item.value));
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item) => {
        const share = formatShare(item.value, total, locale);
        return (
          <li key={item.key} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <bdi className="font-medium">{item.label}</bdi>
              <span className="tabular-nums">
                {formatCount(item.value, locale)}
                {share && (
                  <span className="text-muted-foreground">
                    {" "}
                    · {t("analytics.insights.share", { percent: share })}
                  </span>
                )}
              </span>
            </div>
            <div aria-hidden className="bg-muted h-2 rounded-full">
              <div
                className={`${item.bar} h-2 rounded-full`}
                style={{
                  inlineSize: `${largest > 0 ? (item.value / largest) * 100 : 0}%`,
                }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
