"use client";

import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";

import { appConfig } from "~/config/app";

import { nameFromHost } from "./business-name";

import type { AgentLanguage } from "../agents/lib/create-flow";

interface SetupStageProps {
  readonly preview: AgentPreviewProps;
  readonly children: React.ReactNode;
}

/** The question on one side; what customers will meet on the other. */
export function SetupStage({ preview, children }: SetupStageProps) {
  return (
    <div className="mx-auto grid w-full max-w-140 pt-6 pb-16 md:pt-[max(3rem,8svh)] lg:max-w-280 lg:grid-cols-[minmax(0,30rem)_minmax(0,1fr)] lg:items-start lg:gap-12 xl:gap-16">
      <div className="min-w-0">{children}</div>
      <AgentPreview {...preview} />
    </div>
  );
}

export interface AgentPreviewProps {
  /** As typed; `null` for a business without a website: the chat link then. */
  readonly address: string | null;
  /** Left out: the name the address gives away. */
  readonly businessName?: string;
  readonly agentName: string;
  readonly language: AgentLanguage;
  readonly questions: readonly string[];
}

/**
 * The shop's own site with the agent on it, filled in as the questions are
 * answered. A picture: nothing in it works, and it is hidden from assistive
 * tech because the form says the same in words.
 */
function AgentPreview({
  address,
  businessName,
  agentName,
  language,
  questions,
}: AgentPreviewProps) {
  const isSite = address !== null;
  const shown =
    address
      ?.trim()
      .replace(/^https?:\/\//i, "")
      .replace(/^([^/]+)\/$/, "$1") ?? "";
  const name = (businessName ?? nameFromTyped(shown)).trim();

  return (
    <div
      aria-hidden
      data-testid="setup-agent-preview"
      className="bg-card sticky top-6 hidden h-[clamp(26rem,calc(100svh-13rem),36rem)] flex-col overflow-hidden rounded-xl border select-none lg:flex"
    >
      <div className="flex h-12 shrink-0 items-center justify-center border-b px-4">
        <p
          dir="ltr"
          className="bg-muted text-muted-foreground flex h-7 w-full max-w-80 items-center justify-center gap-1.5 rounded-md px-3 text-xs"
        >
          <Icons.Lock className="size-3 shrink-0" />
          <span className={cn("truncate", shown && "text-foreground")}>
            {isSite ? shown || "example.com" : `${chatHost()}/chat`}
          </span>
        </p>
      </div>
      <div
        dir={language === "ar" ? "rtl" : "ltr"}
        lang={language}
        className="relative flex min-h-0 flex-1"
      >
        {isSite ? (
          <>
            <ShopPage name={name} />
            <div className="absolute end-5 bottom-5 flex w-72 flex-col items-end gap-3">
              <Chat
                agentName={agentName}
                questions={questions}
                className="motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-3 w-full rounded-xl border shadow-lg duration-500"
              />
              <span className="bg-primary text-primary-foreground flex size-12 items-center justify-center rounded-full shadow-md">
                <Icons.ChevronDown className="size-5" />
              </span>
            </div>
          </>
        ) : (
          <Chat
            agentName={agentName}
            questions={questions}
            className="w-full *:px-[max(1rem,50%-11rem)]"
          />
        )}
      </div>
    </div>
  );
}

/** A shop page in outline: only the name on it is real. */
function ShopPage({ name }: { readonly name: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-5 p-6">
      <div className="flex h-7 items-center justify-between gap-6">
        {name ? (
          <span dir="auto" className="min-w-0 truncate text-lg font-semibold">
            {name}
          </span>
        ) : (
          <span className="bg-muted h-4 w-28 rounded-sm" />
        )}
        <span className="flex shrink-0 gap-4">
          <span className="bg-muted h-2 w-10 rounded-full" />
          <span className="bg-muted h-2 w-12 rounded-full" />
          <span className="bg-muted h-2 w-8 rounded-full" />
        </span>
      </div>
      <span className="bg-muted h-2/5 w-full rounded-lg" />
      <span className="flex flex-1 gap-4">
        <span className="bg-muted flex-1 rounded-lg" />
        <span className="bg-muted flex-1 rounded-lg" />
        <span className="bg-muted flex-1 rounded-lg" />
      </span>
    </div>
  );
}

/** The chat as a customer opens it, before the first message. */
function Chat({
  agentName,
  questions,
  className,
}: {
  readonly agentName: string;
  readonly questions: readonly string[];
  readonly className?: string;
}) {
  return (
    <div className={cn("bg-card flex flex-col overflow-hidden", className)}>
      <div className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
        <span className="bg-primary text-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-lg">
          <Icons.MessageCircle className="size-4" />
        </span>
        <span dir="auto" className="min-w-0 truncate text-sm font-semibold">
          {agentName}
        </span>
      </div>
      <div
        // New questions come in with the new kind of business.
        key={questions[0]}
        className="motion-safe:animate-in motion-safe:fade-in-0 flex flex-1 flex-col justify-end gap-2 p-4 duration-300"
      >
        {questions.slice(0, 3).map((question) => (
          <span
            key={question}
            className="rounded-lg border px-3 py-2 text-sm wrap-anywhere"
          >
            {question}
          </span>
        ))}
      </div>
      <div className="px-4 pb-4">
        <div className="border-input flex h-11 items-center justify-end rounded-lg border px-1.5">
          <span className="bg-primary text-primary-foreground flex size-8 items-center justify-center rounded-md">
            <Icons.SendHorizontal className="size-4 rtl:-scale-x-100" />
          </span>
        </div>
      </div>
    </div>
  );
}

/** Half an address has no name in it yet. */
function nameFromTyped(address: string): string {
  if (!/^[^\s/]+\.[^\s/.]{2,}(\/|$)/.test(address)) return "";
  try {
    return nameFromHost(`https://${address}`);
  } catch {
    return "";
  }
}

function chatHost(): string {
  return new URL(appConfig.url).host;
}
