import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { getTranslation } from "~/lib/i18n";

import { ChatStage } from "./chat-stage";
import { Agent, at, Customer } from "./hero-demo";
import { SourceChip } from "./primitives";

const SOURCES = [
  { key: "site", icon: Icons.Globe2 },
  { key: "shipping", icon: Icons.FileText },
  { key: "faq", icon: Icons.FileText },
] as const;

/** When the customer asks for a person; the inbox row follows it. */
const HANDOFF_AT = 4300;

/** Full timeline (~5.2s) plus a hold on the final state, then it loops. */
const LOOP_MS = 9000;

/** "Try a question" presets (#278): which exchange each one replays. */
const PRESETS = [
  { key: "delivery", shift: 0 },
  { key: "gift", shift: -2300 },
  { key: "person", shift: -3900 },
] as const;

/**
 * The hero's product scene (#271, Mirsal): one real-size composite on the
 * night stage. The knowledge sources and the team inbox sit at the inline
 * start; the website chat (following the theme) answers with
 * its source, says when it cannot verify, and hands over, and the inbox row
 * turns to waiting. Server-rendered in its final state (the poster); after
 * load the CSS timeline loops (question → source → answer → handoff), with a
 * pause control. Preset questions replay one scripted exchange: an example,
 * not a live AI call. Reduced motion keeps the poster. Phones show the chat
 * only.
 */
export const HeroScene = async () => {
  const { t } = await getTranslation({ ns: ["marketing", "dashboard"] });
  const customer = t("landing.demo.customer");
  const agent = t("landing.demo.aiChip");
  const thinking = t("landing.demo.thinking");

  const rows = [
    {
      key: "handoff",
      name: t("landing.handoff.customerName"),
      preview: t("landing.demo.q3"),
      state: t("dashboard:inbox.handling.waiting"),
      isWaiting: true,
    },
    {
      key: "two",
      name: t("landing.inbox.rows.two.name"),
      preview: t("landing.inbox.rows.two.preview"),
      state: agent,
      isWaiting: false,
    },
    {
      key: "three",
      name: t("landing.inbox.rows.three.name"),
      preview: t("landing.inbox.rows.three.preview"),
      state: t("dashboard:inbox.handling.closed"),
      isWaiting: false,
    },
  ];

  return (
    <figure className="relative flex flex-col gap-4">
      <ChatStage
        trigger="load"
        loop={LOOP_MS}
        replayLabel={t("landing.demo.replay")}
        pauseLabel={t("landing.demo.pause")}
        playLabel={t("landing.demo.play")}
        replayClassName="-bottom-11 end-0 sm:-bottom-12"
      >
        {/* Each panel names itself; phones show the chat panel only. */}
        <div className="bg-card grid grid-cols-1 gap-3 rounded-t-2xl border border-b-0 p-2.5 pb-0 shadow-(--elevation-lg) sm:gap-4 sm:p-4 sm:pb-0 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <div className="hidden min-w-0 flex-col gap-4 md:flex">
            {/* 1. Knowledge sources */}
            <div
              role="group"
              aria-label={t("landing.grounded.panel")}
              className="bg-muted flex flex-col gap-2 rounded-xl p-3"
            >
              <p className="text-muted-foreground flex items-center gap-2 px-1 text-sm font-medium">
                <Icons.BookOpen aria-hidden className="size-4" />
                {t("landing.grounded.panel")}
              </p>
              <ul className="flex flex-col gap-1.5">
                {SOURCES.map(({ key, icon: Icon }) => (
                  <li
                    key={key}
                    className="bg-card flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm"
                  >
                    <Icon
                      aria-hidden
                      className="text-primary size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {t(`landing.grounded.sources.${key}`)}
                    </span>
                    <span className="text-success inline-flex shrink-0 items-center gap-1 text-xs font-medium">
                      <Icons.Check aria-hidden className="size-3.5" />
                      {t("landing.grounded.ready")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            {/* 2. The team's inbox */}
            <div
              role="group"
              aria-label={t("landing.handoff.inbox")}
              className="bg-muted flex flex-1 flex-col gap-2 rounded-t-xl p-3"
            >
              <p className="text-muted-foreground flex items-center gap-2 px-1 text-sm font-medium">
                <Icons.Inbox aria-hidden className="size-4" />
                {t("landing.handoff.inbox")}
              </p>
              <ul className="flex flex-col gap-1">
                {rows.map((row) => (
                  <li
                    key={row.key}
                    data-at={row.isWaiting ? "" : undefined}
                    data-scene={row.isWaiting ? "person" : undefined}
                    style={row.isWaiting ? at(HANDOFF_AT + 500) : undefined}
                    className={cn(
                      "flex flex-col gap-0.5 rounded-lg px-3 py-2.5 text-sm",
                      row.isWaiting && "bg-card ring-border ring-1",
                    )}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{row.name}</span>
                      <span
                        className={cn(
                          "shrink-0 text-xs",
                          row.isWaiting
                            ? "bg-warning text-warning-foreground rounded-full px-2 py-0.5 font-medium"
                            : "text-muted-foreground",
                        )}
                      >
                        {row.state}
                      </span>
                    </span>
                    <span className="text-muted-foreground truncate text-xs">
                      <bdi dir="auto">{row.preview}</bdi>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* 3. The chat on the store's website, following the theme (#885). */}
          <div
            role="group"
            aria-label={t("landing.demo.label")}
            className="bg-card text-card-foreground flex min-w-0 flex-col overflow-hidden rounded-t-xl border border-b-0"
          >
            <div className="bg-secondary text-secondary-foreground flex items-center gap-3 border-b px-4 py-3">
              <span
                aria-hidden
                className="bg-glow text-glow-foreground flex size-9 shrink-0 items-center justify-center rounded-lg"
              >
                <Icons.MessageCircle className="size-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">
                  {t("landing.demo.agentName")}
                </p>
                <p className="truncate text-xs opacity-80">
                  {t("landing.demo.online")}
                </p>
              </div>
              <span className="bg-foreground/10 shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium">
                {agent}
              </span>
            </div>

            <ol className="flex flex-col gap-3 px-4 py-5 sm:px-5">
              <Customer
                label={customer}
                text={t("landing.demo.q1")}
                ms={0}
                scene="delivery"
              />
              <Agent
                label={agent}
                scene="delivery"
                thinking={thinking}
                text={t("landing.demo.a1")}
                ms={400}
              >
                <span data-at style={at(1800)} className="ms-1 inline-flex">
                  <SourceChip
                    label={t("landing.demo.source")}
                    name={t("landing.demo.sourceName")}
                  />
                </span>
              </Agent>
              <Customer
                label={customer}
                text={t("landing.demo.q2")}
                ms={2300}
                scene="gift"
              />
              <Agent
                label={agent}
                scene="gift"
                thinking={thinking}
                text={t("landing.demo.a2")}
                ms={2700}
              />
              <Customer
                label={customer}
                text={t("landing.demo.q3")}
                ms={3900}
                scene="person"
              />
              <li
                data-at
                data-scene="person"
                style={at(HANDOFF_AT)}
                className="bg-secondary text-secondary-foreground flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
              >
                <Icons.Headset
                  aria-hidden
                  className="text-warning size-4 shrink-0"
                />
                <span>{t("landing.demo.handoff")}</span>
              </li>
            </ol>

            {/* Try it: replays one scripted exchange (an example, not live AI). */}
            <div
              role="group"
              aria-label={t("landing.demo.try")}
              className="mt-auto flex flex-wrap items-center gap-2 border-t px-4 py-3 sm:px-5"
            >
              <span className="text-muted-foreground text-xs font-medium">
                {t("landing.demo.try")}
              </span>
              {PRESETS.map(({ key, shift }) => (
                <button
                  key={key}
                  type="button"
                  data-preset={key}
                  data-shift={shift}
                  aria-pressed="false"
                  className={buttonVariants({
                    variant: "outline",
                    size: "sm",
                    className:
                      "aria-pressed:bg-accent aria-pressed:text-accent-foreground h-8 rounded-full text-xs",
                  })}
                >
                  {t(`landing.demo.presets.${key}`)}
                </button>
              ))}
            </div>
          </div>
        </div>
      </ChatStage>
      <figcaption className="text-muted-foreground flex items-center justify-center gap-1.5 px-12 pb-8 text-center text-xs sm:pb-10">
        <Icons.Info aria-hidden className="size-3.5 shrink-0" />
        {t("landing.demo.caption")}
      </figcaption>
    </figure>
  );
};
