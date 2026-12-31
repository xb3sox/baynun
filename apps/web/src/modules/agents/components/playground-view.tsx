"use client";

import { useChat } from "@ai-sdk/react";
import { useQuery } from "@tanstack/react-query";
import { DefaultChatTransport } from "ai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Chip } from "@workspace/ui-web/chip";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@workspace/ui-web/input-group";
import { Label } from "@workspace/ui-web/label";
import { Message, MessageContent } from "@workspace/ui-web/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@workspace/ui-web/message-scroller";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { SourcePill } from "@workspace/ui-web/source-pill";
import { Switch } from "@workspace/ui-web/switch";

import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { agentBehaviourQuery } from "../behaviour/behaviour";
import { fetchVersions, versionsKey } from "../flows/flows-api";
import { useApiErrorText } from "../hooks/use-api-error-text";
import { useTestDraft } from "../hooks/use-test-draft";
import { apiErrorFromChatError } from "../lib/api-error";
import { citationLabel } from "../lib/hosted-chat";
import { correctionDraft } from "../lib/playground";
import { ChatMessage, ChatReplyAnnouncer, lastReply } from "./chat-message";
import { KnowledgeQaTab } from "./knowledge-qa-tab";
import { LanguageField } from "./language-field";

import type { AgentLanguage } from "../lib/create-flow";
import type { UIMessage } from "ai";
import type { KeyboardEvent } from "react";

const messageSourceSchema = z.object({
  id: z.string(),
  citationIndex: z.number(),
  quotedContent: z.string(),
  similarityScore: z.number(),
  sourceName: z.string().nullable(),
  pageNumber: z.number().nullable(),
});

const conversationDetailSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      senderType: z.enum(["visitor", "agent", "human"]),
      content: z.string(),
      sources: z.array(messageSourceSchema).optional(),
    }),
  ),
});

type CitationSource = z.infer<typeof messageSourceSchema>;

export function PlaygroundView({
  agentId,
  suggestions: suggestionsProp,
  withPanel = false,
  className,
}: {
  agentId: string;
  /**
   * Starter questions shown while the conversation is empty. The Test tab
   * leaves it out and shows the agent's saved ones (issue #101).
   */
  suggestions?: string[];
  /**
   * The agent's Test tab: sources and quick settings beside the chat (a
   * sheet on small screens), a visitor language switcher and "Fix this
   * answer" corrections.
   */
  withPanel?: boolean;
  className?: string;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  // Server notices (a timed-out turn) follow the visitor's language: this
  // page's, unless the Test tab switches it.
  const [visitorLanguage, setVisitorLanguage] = useState<AgentLanguage>(
    i18n.language === "ar" ? "ar" : "en",
  );
  const locale = withPanel ? visitorLanguage : i18n.language;
  const [panelOpen, setPanelOpen] = useState(false);
  const [fixIndex, setFixIndex] = useState<number | null>(null);
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const [wantsDraft, setWantsDraft] = useTestDraft();
  const testsDraft = withPanel && wantsDraft;
  // Each has its own conversation: one is never answered by two versions.
  const liveKey = `baynun:playground:${orgId}:${agentId}`;
  const draftKey = `${liveKey}:draft`;
  const storageKey = testsDraft ? draftKey : liveKey;
  const behaviourQuery = useQuery({
    ...agentBehaviourQuery(orgId, agentId),
    enabled: withPanel && !suggestionsProp && !!orgId,
  });
  const suggestions =
    suggestionsProp ?? behaviourQuery.data?.agent.suggestedPrompts ?? [];

  const [input, setInput] = useState("");
  const [strictGrounding, setStrictGrounding] = useState(false);
  const versionsQuery = useQuery({
    queryKey: versionsKey(orgId, agentId),
    queryFn: () => fetchVersions(orgId, agentId),
    enabled: withPanel && !!orgId,
  });
  // The newest version is a draft while another one is live.
  const newest = versionsQuery.data?.versions[0];
  const hasDraft = !!newest && !newest.isLive;
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [turnSources, setTurnSources] = useState<CitationSource[][]>([]);
  const [selectedCitation, setSelectedCitation] =
    useState<CitationSource | null>(null);
  // Counts the new conversations: details asked for before one are dropped.
  const resets = useRef(0);

  const fetchConversationDetails = useCallback(
    async (convId: string): Promise<UIMessage[]> => {
      if (!orgId) return [];
      const startedAt = resets.current;
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agentId}/chat/conversations/${convId}`,
        { credentials: "include" },
      );
      if (!res.ok) return [];
      const parsed = conversationDetailSchema.safeParse(await res.json());
      if (!parsed.success || startedAt !== resets.current) return [];

      const byAssistantTurn: CitationSource[][] = [];
      const uiMsgs: UIMessage[] = parsed.data.messages.map((m) => {
        if (m.senderType !== "visitor") {
          byAssistantTurn.push(m.sources ?? []);
        }
        return {
          id: m.id,
          role: m.senderType === "visitor" ? "user" : "assistant",
          parts: [{ type: "text", text: m.content }],
        };
      });
      setTurnSources(byAssistantTurn);
      const latestTurnSources =
        [...byAssistantTurn].reverse().find((list) => list.length > 0) ?? [];
      setSelectedCitation((prev) => prev ?? latestTurnSources[0] ?? null);
      return uiMsgs;
    },
    [orgId, agentId],
  );

  const transport = useMemo(() => {
    const customFetch: typeof fetch = async (url, init) => {
      const currentConvId =
        conversationId ??
        (typeof window !== "undefined"
          ? window.sessionStorage.getItem(storageKey)
          : null);
      let nextInit = init;
      if (init?.body && typeof init.body === "string" && currentConvId) {
        try {
          const parsedBody = z
            .record(z.string(), z.unknown())
            .parse(JSON.parse(init.body));
          nextInit = {
            ...init,
            body: JSON.stringify({
              ...parsedBody,
              conversationId: currentConvId,
            }),
          };
        } catch {
          nextInit = init;
        }
      }
      const res = await fetch(url, nextInit);
      const headerConvId = res.headers.get("X-Conversation-Id");
      if (headerConvId && !init?.signal?.aborted) {
        setConversationId(headerConvId);
        if (typeof window !== "undefined") {
          window.sessionStorage.setItem(storageKey, headerConvId);
        }
      }
      return res;
    };

    return new DefaultChatTransport({
      api: `/api/organizations/${orgId}/agents/${agentId}/chat/stream`,
      fetch: customFetch,
      body: {
        minScoreThreshold: strictGrounding ? 0.75 : 0.25,
        locale,
        ...(testsDraft ? { draft: true } : {}),
      },
    });
  }, [
    orgId,
    agentId,
    strictGrounding,
    storageKey,
    conversationId,
    locale,
    testsDraft,
  ]);

  const {
    messages,
    setMessages,
    sendMessage,
    status,
    error,
    regenerate,
    stop,
  } = useChat({
    // Another id is another chat: a running answer stays in the old one.
    id: storageKey,
    transport,
    onFinish: ({ isAbort }) => {
      if (isAbort) return;
      const activeConvId =
        conversationId ??
        (typeof window !== "undefined"
          ? window.sessionStorage.getItem(storageKey)
          : null);
      if (activeConvId) {
        void fetchConversationDetails(activeConvId);
      }
    },
  });

  const resetConversation = () => {
    void stop();
    resets.current += 1;
    setConversationId(null);
    setMessages([]);
    setTurnSources([]);
    setSelectedCitation(null);
    setFixIndex(null);
    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(liveKey);
      window.sessionStorage.removeItem(draftKey);
    }
  };

  // The switch, a link, back or the address: each change starts a new
  // conversation. Runs before the saved one is read below.
  const lastRender = useRef({ testsDraft, stop });
  useEffect(() => {
    const last = lastRender.current;
    lastRender.current = { testsDraft, stop };
    if (last.testsDraft === testsDraft) return;
    void last.stop();
    resetConversation();
  });

  useEffect(() => {
    if (!orgId || typeof window === "undefined") return;
    const saved = window.sessionStorage.getItem(storageKey);
    if (!saved) return;

    let cancelled = false;
    async function hydrate() {
      const hydrated = await fetchConversationDetails(saved!);
      if (cancelled) return;
      setConversationId(saved);
      if (hydrated.length > 0) {
        setMessages(hydrated);
      }
    }
    void hydrate();

    return () => {
      cancelled = true;
    };
  }, [orgId, storageKey, fetchConversationDetails, setMessages]);

  if (!orgId) {
    return <Skeleton className="h-96 w-full" />;
  }

  const messagesToDisplay = messages.filter((m) =>
    ["assistant", "user"].includes(m.role),
  );
  const isLoading = ["submitted", "streaming"].includes(status);

  const submit = (text: string) => {
    const value = text.trim();
    if (!value || isLoading) return;
    void sendMessage({ text: value });
    setInput("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit(input);
    }
  };

  const turns = messagesToDisplay.map((msg) => ({
    role: msg.role,
    text: messageText(msg),
  }));

  const selectCitation = (src: CitationSource) => {
    setSelectedCitation(src);
    // The passage shows in the side panel; small screens open it as a sheet.
    if (withPanel && !window.matchMedia("(min-width: 64rem)").matches) {
      setPanelOpen(true);
    }
  };

  const strictToggle = (id: string) => (
    <div className="flex items-center justify-between gap-3">
      <div className="flex flex-col">
        <Label htmlFor={id} className="font-medium">
          {t("agents.strictToggle")}
        </Label>
        <span className="text-muted-foreground text-xs">
          {t("agents.strictHint")}
        </span>
      </div>
      <Switch
        id={id}
        checked={strictGrounding}
        onCheckedChange={setStrictGrounding}
      />
    </div>
  );

  const draftToggle = (id: string) => (
    <div className="flex items-center justify-between gap-3">
      <div className="flex flex-col">
        <Label htmlFor={id} className="font-medium">
          {t("agents.draftToggle")}
        </Label>
        <span className="text-muted-foreground text-xs">
          {t("agents.draftHint")}
        </span>
      </div>
      <Switch
        id={id}
        checked={wantsDraft}
        disabled={isLoading}
        onCheckedChange={(checked) => void setWantsDraft(checked)}
      />
    </div>
  );

  const passage = selectedCitation && (
    <blockquote className="bg-muted text-muted-foreground rounded border-s-2 p-2 text-xs">
      {selectedCitation.quotedContent}
    </blockquote>
  );

  // Rendered in the aside and in the small-screen sheet: ids need a prefix.
  const panel = (idPrefix: string) => (
    <div className="flex flex-col gap-5">
      <Button
        type="button"
        variant="outline"
        disabled={!conversationId && messagesToDisplay.length === 0}
        onClick={resetConversation}
      >
        <Icons.RotateCcw />
        {t("agents.newConversation")}
      </Button>
      <LanguageField
        idPrefix={`${idPrefix}-visitor`}
        value={visitorLanguage}
        onChange={setVisitorLanguage}
        label={t("agents.playgroundLanguage.label")}
        hint={t("agents.playgroundLanguage.hint")}
      />
      {hasDraft && draftToggle(`${idPrefix}-draft`)}
      {strictToggle(`${idPrefix}-strict`)}
      <section
        aria-labelledby={`${idPrefix}-sources`}
        className="flex flex-col gap-2"
      >
        <h2 id={`${idPrefix}-sources`} className="text-sm font-medium">
          {t("agents.citationsHeading")}
        </h2>
        {selectedCitation ? (
          <>
            <p className="text-xs font-medium">
              <bdi>{`[${selectedCitation.citationIndex}] ${selectedCitation.sourceName ?? ""}`}</bdi>
            </p>
            {passage}
          </>
        ) : (
          <p className="text-muted-foreground text-xs">
            {t("agents.playgroundSourcesEmpty")}
          </p>
        )}
      </section>
    </div>
  );

  const chat = (
    <>
      {error && (
        <div
          role="alert"
          className="border-destructive/50 bg-destructive/10 text-destructive flex items-center justify-between rounded-lg border px-4 py-2 text-sm"
        >
          <span>{chatErrorText(error, errorText)}</span>
          <Button variant="outline" size="sm" onClick={() => void regenerate()}>
            {t("agents.retry")}
          </Button>
        </div>
      )}

      <ChatReplyAnnouncer
        reply={lastReply(messagesToDisplay)}
        isStreaming={isLoading}
        hasError={status === "error"}
      />

      <MessageScrollerProvider autoScroll>
        <MessageScroller>
          <MessageScrollerViewport>
            <MessageScrollerContent className="gap-4 py-2">
              {messagesToDisplay.length === 0 && !isLoading ? (
                <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-3 py-12 text-center text-sm">
                  <span className="bg-accent text-accent-foreground grid size-11 place-items-center rounded-xl">
                    <Icons.MessageCircle aria-hidden className="size-5" />
                  </span>
                  <p className="max-w-md text-pretty">
                    {t("agents.playgroundEmpty")}
                  </p>
                  {suggestions.length > 0 && (
                    <div className="mt-2 flex flex-col items-center gap-2">
                      <p className="text-foreground text-xs font-medium">
                        {t("agents.suggestionsLabel")}
                      </p>
                      <ul className="flex flex-wrap justify-center gap-2">
                        {suggestions.map((question) => (
                          <li key={question}>
                            <Chip
                              dir="auto"
                              className="max-w-full text-start whitespace-normal"
                              onClick={() => submit(question)}
                            >
                              {question}
                            </Chip>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              ) : (
                messagesToDisplay.map((msg, msgIdx) => {
                  const isUser = msg.role === "user";
                  const assistantTurnIndex = isUser
                    ? -1
                    : messagesToDisplay
                        .slice(0, msgIdx + 1)
                        .filter((m) => m.role !== "user").length - 1;
                  const msgSources =
                    assistantTurnIndex >= 0
                      ? (turnSources[assistantTurnIndex] ?? [])
                      : [];
                  const text = turns[msgIdx]?.text ?? "";
                  const isStreaming =
                    isLoading && msgIdx === messagesToDisplay.length - 1;
                  const canFix = withPanel && !isUser && !isStreaming && !!text;

                  return (
                    <MessageScrollerItem
                      key={msg.id}
                      messageId={msg.id}
                      scrollAnchor={isUser}
                    >
                      <Message align={isUser ? "end" : "start"}>
                        <MessageContent>
                          <ChatMessage
                            text={text}
                            align={isUser ? "end" : "start"}
                            variant={isUser ? "secondary" : "ai"}
                            markdown={!isUser}
                            streaming={!isUser}
                          />
                          {!isUser && msgSources.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-2">
                              {msgSources.map((src) => (
                                <SourcePill
                                  key={src.id}
                                  name={
                                    src.sourceName ?? t("inbox.sources.heading")
                                  }
                                  aria-label={citationLabel(
                                    src,
                                    (page) =>
                                      t("agents.hostedCitationPage", { page }),
                                    t("inbox.sources.heading"),
                                  )}
                                  aria-pressed={selectedCitation?.id === src.id}
                                  onClick={() => selectCitation(src)}
                                />
                              ))}
                            </div>
                          )}
                          {canFix && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="mt-1 self-start"
                              onClick={() => setFixIndex(msgIdx)}
                            >
                              <Icons.Pencil />
                              {t("agents.fixAnswer.action")}
                            </Button>
                          )}
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  );
                })
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton label={t("agents.scrollToLatest")} />
        </MessageScroller>
      </MessageScrollerProvider>

      {!withPanel && selectedCitation && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-sm font-medium">
              {t("agents.citationsHeading")}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 pb-3">
            {passage}
          </CardContent>
        </Card>
      )}

      {/* Never shorter than its text box, or the placeholder sits on the border;
          one line on phones, to leave the chat its room. */}
      <InputGroup className="shrink-0">
        <InputGroupTextarea
          rows={1}
          className="max-md:max-h-32 max-md:min-h-11 max-md:py-3"
          aria-label={t("agents.messageLabel")}
          placeholder={t("agents.messagePlaceholder")}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            aria-label={t("agents.sendMessage")}
            variant="default"
            size="icon-sm"
            disabled={!input.trim() || isLoading}
            onClick={() => submit(input)}
          >
            <Icons.SendHorizontal className="size-4 rtl:-scale-x-100" />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </>
  );

  if (!withPanel) {
    return (
      <div
        className={cn(
          "mx-auto flex h-[calc(100svh-14rem)] w-full max-w-3xl flex-col gap-4",
          className,
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2">
          <div className="flex flex-col">
            <Label htmlFor="strict-grounding-toggle" className="font-medium">
              {t("agents.strictToggle")}
            </Label>
            <span className="text-muted-foreground text-xs">
              {t("agents.strictHint")}
            </span>
          </div>
          <div className="flex items-center gap-3">
            {conversationId && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={resetConversation}
              >
                {t("agents.newConversation")}
              </Button>
            )}
            <Switch
              id="strict-grounding-toggle"
              checked={strictGrounding}
              onCheckedChange={setStrictGrounding}
            />
          </div>
        </div>
        {chat}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "grid min-h-0 w-full flex-1 grid-rows-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start",
        className,
      )}
    >
      <div className="flex h-full min-h-72 min-w-0 flex-col gap-4 *:data-[slot=input-group]:shrink-0">
        <div className="flex justify-end lg:hidden">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setPanelOpen(true)}
          >
            <Icons.Settings2 />
            {t("agents.playgroundPanel")}
          </Button>
        </div>
        {chat}
      </div>

      <aside
        aria-label={t("agents.playgroundPanel")}
        className="bg-muted/60 hidden rounded-xl p-4 lg:block"
      >
        {panel("playground-aside")}
      </aside>

      <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-sm lg:hidden">
          <SheetHeader>
            <SheetTitle>{t("agents.playgroundPanel")}</SheetTitle>
          </SheetHeader>
          <div className="px-4 pb-4">{panel("playground-sheet")}</div>
        </SheetContent>
      </Sheet>

      <Sheet
        open={fixIndex !== null}
        onOpenChange={(open) => {
          if (!open) setFixIndex(null);
        }}
      >
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{t("agents.fixAnswer.title")}</SheetTitle>
            <SheetDescription>
              {t("agents.fixAnswer.description")}
            </SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-4">
            {fixIndex !== null && (
              <KnowledgeQaTab
                key={fixIndex}
                orgId={orgId}
                agentId={agentId}
                initial={correctionDraft(turns, fixIndex)}
                onAdded={() => setFixIndex(null)}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function messageText(msg: UIMessage): string {
  return msg.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
}

/** A refused request (spend cap, quota) in the page's language. */
function chatErrorText(error: Error, errorText: (error: unknown) => string) {
  const apiError = apiErrorFromChatError(error);
  return apiError ? errorText(apiError) : error.message;
}
