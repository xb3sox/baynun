"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
} from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@workspace/ui-web/popover";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { SourcePill } from "@workspace/ui-web/source-pill";

import { RowMenu } from "~/modules/common/records/row-menu";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { agentBehaviourQuery } from "../behaviour/behaviour";
import { fetchVersions, versionsKey } from "../flows/flows-api";
import { useAgentWorkspace } from "../hooks/use-agent-workspace";
import { usePlaygroundChat } from "../hooks/use-playground-chat";
import { useTestDraft } from "../hooks/use-test-draft";
import { citationLabel } from "../lib/hosted-chat";
import { correctionDraft } from "../lib/playground";
import { ChatSkeleton } from "./agent-page-skeleton";
import { KnowledgeQaTab } from "./knowledge-qa-tab";
import { PlaygroundChat } from "./playground-chat";
import { PlaygroundPanel, SourcePassage } from "./playground-panel";

import type {
  CitationSource,
  PlaygroundChat as Chat,
} from "../hooks/use-playground-chat";
import type { AgentLanguage } from "../lib/create-flow";
import type { ReactNode, Ref } from "react";

interface PlaygroundViewProps {
  readonly agentId: string;
  /**
   * - `page`: the agent's Test page, with sources, controls and health
   *   beside the chat (a sheet on small screens).
   * - `dock`: beside any other page of the agent, or in a sheet.
   * - `setup`: the first run, before the agent has pages.
   */
  readonly variant?: "page" | "dock" | "setup";
  /**
   * Starter questions shown while the conversation is empty. Left out, the
   * agent's saved ones show (issue #101).
   */
  readonly suggestions?: readonly string[];
  /** Which version answers. The page reads it from the address instead. */
  readonly version?: "live" | "draft";
  /** Where the conversation is kept; a new key starts a new conversation. */
  readonly conversationKey?: string;
  readonly className?: string;
  /** The panel's own close button. */
  readonly closeButton?: ReactNode;
  /** Under the panel's title: which version answers. */
  readonly statusLine?: ReactNode;
  readonly emptyNote?: string;
  readonly chatNote?: string;
  readonly composerRef?: Ref<HTMLTextAreaElement>;
  readonly onAsk?: () => void;
}

/** The operator's private test chat. No message goes to a customer. */
export function PlaygroundView({
  agentId,
  variant = "setup",
  suggestions: givenSuggestions,
  version = "live",
  conversationKey,
  className,
  closeButton,
  statusLine,
  emptyNote,
  chatNote,
  composerRef,
  onAsk,
}: PlaygroundViewProps) {
  const { t, i18n } = useTranslation("dashboard");
  const isPage = variant === "page";
  // Server notices (a timed-out turn) follow the customer's language: this
  // page's, unless the Test page switches it.
  const [customerLanguage, setCustomerLanguage] = useState<AgentLanguage>(
    i18n.language === "ar" ? "ar" : "en",
  );
  const [fixing, setFixing] = useState<string | null>(null);
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const { detail } = useAgentWorkspace();
  const canAddKnowledge = usePermission({ knowledge: ["create"] }).allowed;
  const [wantsDraft] = useTestDraft();
  const isDraft = isPage ? wantsDraft : version === "draft";
  // Each has its own conversation: one is never answered by two versions.
  const liveKey = `baynun:playground:${orgId}:${agentId}`;
  const draftKey = `${liveKey}:draft`;
  const storageKey = conversationKey ?? (isDraft ? draftKey : liveKey);

  const behaviour = useQuery({
    ...agentBehaviourQuery(orgId, agentId),
    enabled: !givenSuggestions && !!orgId,
  });
  const suggestions =
    givenSuggestions ??
    // The agent's own copy fills the first paint, so nothing jumps in.
    (behaviour.data ?? detail)?.agent.suggestedPrompts ??
    [];

  const chat = usePlaygroundChat({
    orgId,
    agentId,
    isDraft,
    locale: isPage ? customerLanguage : i18n.language,
    storageKey,
    topic: conversationKey ?? (isDraft ? "draft" : "live"),
    ownKeys: conversationKey ? [conversationKey] : [liveKey, draftKey],
  });

  if (!orgId) {
    return (
      <ChatSkeleton
        className={cn(
          variant !== "dock" && "rounded-xl border",
          variant === "setup" && "h-96",
          className,
        )}
      />
    );
  }

  const canFix = variant !== "setup" && canAddKnowledge;
  const fixIndex = chat.messages.findIndex((message) => message.id === fixing);

  const shared = {
    chat,
    suggestions,
    emptyNote,
    chatNote,
    composerRef,
    onAsk,
    onFix: canFix ? setFixing : undefined,
  };

  return (
    <>
      {isPage ? (
        <TestPage
          agentId={agentId}
          className={className}
          customerLanguage={customerLanguage}
          onCustomerLanguageChange={setCustomerLanguage}
          {...shared}
        />
      ) : (
        <div
          className={cn(
            "bg-card flex min-h-0 flex-col",
            variant === "setup" && "overflow-hidden rounded-xl border",
            className,
          )}
        >
          {variant === "dock" ? (
            <div className="flex flex-col gap-0.5 border-b py-1.5 ps-4 pe-2">
              <div className="flex min-h-9 items-center gap-1">
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
                  {t("agents.review.testChat")}
                </h2>
                <NewChat chat={chat} />
                {closeButton}
              </div>
              {statusLine}
            </div>
          ) : (
            <SetupBar chat={chat} />
          )}
          <PlaygroundChat
            {...shared}
            renderSource={(source) => <SourcePopover source={source} />}
          />
        </div>
      )}

      <Sheet
        open={fixIndex >= 0}
        onOpenChange={(open) => {
          if (!open) setFixing(null);
        }}
      >
        <SheetContent size="sm">
          <SheetHeader>
            <SheetTitle>{t("agents.fixAnswer.title")}</SheetTitle>
            <SheetDescription>
              {t("agents.fixAnswer.description")}
            </SheetDescription>
          </SheetHeader>
          <SheetBody className="pb-6">
            {fixIndex >= 0 && (
              <KnowledgeQaTab
                key={fixing}
                orgId={orgId}
                agentId={agentId}
                initial={correctionDraft(chat.messages, fixIndex)}
                onAdded={() => setFixing(null)}
              />
            )}
          </SheetBody>
        </SheetContent>
      </Sheet>
    </>
  );
}

function TestPage({
  agentId,
  chat,
  className,
  customerLanguage,
  onCustomerLanguageChange,
  ...shared
}: Omit<Parameters<typeof PlaygroundChat>[0], "renderSource"> & {
  agentId: string;
  className?: string;
  customerLanguage: AgentLanguage;
  onCustomerLanguageChange: (language: AgentLanguage) => void;
}) {
  const { t } = useTranslation("dashboard");
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const {
    detail,
    liveVersion,
    newestVersion,
    hasDraft: hasTwoVersions,
  } = useAgentWorkspace();
  const versions = useQuery({
    queryKey: versionsKey(orgId, agentId),
    queryFn: () => fetchVersions(orgId, agentId),
    enabled: !!orgId,
  });
  const [wantsDraft, setWantsDraft] = useTestDraft();
  // The newest version is a draft while another one is live. Before the
  // first publish there is only one version to test: nothing to switch.
  const newest = versions.data?.versions[0];
  const hasDraft =
    !!newest && !newest.isLive && !(detail && liveVersion === null);
  const testing = wantsDraft ? newestVersion : (liveVersion ?? newestVersion);

  const panel = {
    agentId,
    chat,
    hasDraft,
    customerLanguage,
    onCustomerLanguageChange,
  };
  const testChanges = (className: string) => (
    <Button
      type="button"
      variant="link"
      className={className}
      disabled={chat.isBusy}
      onClick={() => void setWantsDraft(true)}
    >
      {t("agents.testChanges")}
    </Button>
  );

  return (
    <div className={cn("flex min-h-0 w-full gap-6", className)}>
      <section
        aria-label={t("agents.review.testChat")}
        className="bg-card flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border"
      >
        <div className="flex min-h-14 items-center gap-2 border-b py-1.5 ps-4 pe-2">
          <p className="text-muted-foreground min-w-0 flex-1 text-sm text-pretty">
            {/* Which version answers matters only while there are two. */}
            {hasTwoVersions && testing !== null && (
              <>
                <span className="text-foreground font-medium">
                  {testing === liveVersion
                    ? t("agents.review.testingLive", { number: testing })
                    : t("agents.review.testingDraft", { number: testing })}
                </span>
                <span aria-hidden className="max-sm:hidden">
                  {" · "}
                </span>
              </>
            )}
            {/* A phone has no room for the sentence beside "New chat". */}
            <span
              className={cn(
                "max-sm:text-[0.8125rem] max-sm:leading-5",
                hasTwoVersions && "max-sm:block",
                chat.canReset && "max-sm:hidden",
              )}
            >
              {t("agents.review.preview")}
            </span>
            {chat.canReset && !hasTwoVersions && (
              <span className="sm:hidden">{t("agents.dock.privateShort")}</span>
            )}
          </p>
          {/* From `lg` the panel beside it has the same switch in view. */}
          {hasDraft &&
            !wantsDraft &&
            testChanges("px-1.5 max-sm:hidden lg:hidden")}
          <NewChat chat={chat} />
          <Button
            type="button"
            variant="ghost"
            className="lg:hidden"
            onClick={() => setIsPanelOpen(true)}
          >
            <Icons.Settings2 aria-hidden className="max-sm:hidden" />
            {t("agents.dock.options")}
          </Button>
        </div>
        {hasDraft && !wantsDraft && (
          <div className="border-b px-2 sm:hidden">{testChanges("px-2")}</div>
        )}
        <PlaygroundChat
          chat={chat}
          {...shared}
          renderSource={(source) => (
            <SourcePill
              size="sm"
              {...sourceNames(source, t)}
              aria-pressed={chat.selectedSource?.id === source.id}
              onClick={() => {
                chat.setSelectedSource(source);
                // The passage shows in the side panel; small screens open it
                // as a sheet.
                if (!window.matchMedia("(min-width: 64rem)").matches) {
                  setIsPanelOpen(true);
                }
              }}
            />
          )}
        />
      </section>

      <aside
        aria-label={t("agents.playgroundPanel")}
        // One column that scrolls when both cards do not fit. Its scrollbar
        // stands in the page's margin, beside the cards.
        className="-me-4 hidden w-84 shrink-0 overflow-y-auto overscroll-contain pe-4 lg:block"
      >
        <PlaygroundPanel
          {...panel}
          idPrefix="playground-aside"
          // How to test, and how the agent does.
          className="flex flex-col gap-4"
          groupClassName="bg-card rounded-xl border p-4"
        />
      </aside>

      <Sheet open={isPanelOpen} onOpenChange={setIsPanelOpen}>
        <SheetContent size="sm" className="lg:hidden">
          <SheetHeader>
            <SheetTitle>{t("agents.playgroundPanel")}</SheetTitle>
          </SheetHeader>
          <SheetBody className="pb-6">
            <PlaygroundPanel
              {...panel}
              idPrefix="playground-sheet"
              className="flex flex-col divide-y"
              groupClassName="py-4 first:pt-0 last:pb-0"
            />
          </SheetBody>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/** There from the first message: before it, there is nothing to start over. */
function NewChat({ chat }: { chat: Chat }) {
  const { t } = useTranslation("dashboard");
  if (!chat.canReset) return null;
  return (
    <Button type="button" variant="ghost" onClick={chat.reset}>
      <Icons.RotateCcw aria-hidden className="max-sm:hidden" />
      {t("agents.dock.newChat")}
    </Button>
  );
}

/** The first run keeps the rarely used controls out of the way. */
function SetupBar({ chat }: { chat: Chat }) {
  const { t } = useTranslation("dashboard");
  const title = t("agents.review.testChat");
  return (
    <div className="flex min-h-12 items-center justify-between gap-2 border-b py-1 ps-4 pe-2">
      <h2 className="min-w-0 truncate text-sm font-semibold">{title}</h2>
      <RowMenu name={title}>
        <DropdownMenuCheckboxItem
          checked={chat.isStrict}
          onCheckedChange={chat.setIsStrict}
        >
          {t("agents.strictToggle")}
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem disabled={!chat.canReset} onClick={chat.reset}>
          {t("agents.dock.newChat")}
        </DropdownMenuItem>
      </RowMenu>
    </div>
  );
}

/** Where there is no side panel, the passage opens beside its button. */
function SourcePopover({ source }: { source: CitationSource }) {
  const { t } = useTranslation("dashboard");
  return (
    <Popover>
      <PopoverTrigger
        render={<SourcePill size="sm" {...sourceNames(source, t)} />}
      />
      <PopoverContent
        align="start"
        className="max-h-72 w-80 max-w-[calc(100vw-2rem)] gap-2 overflow-y-auto"
      >
        <SourcePassage source={source} />
      </PopoverContent>
    </Popover>
  );
}

function sourceNames(
  source: CitationSource,
  t: ReturnType<typeof useTranslation<"dashboard">>["t"],
) {
  const fallback = t("inbox.sources.heading");
  return {
    name: source.sourceName ?? fallback,
    "aria-label": citationLabel(
      source,
      (page) => t("agents.hostedCitationPage", { page }),
      fallback,
    ),
  };
}
