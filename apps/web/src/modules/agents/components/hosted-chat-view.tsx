"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Avatar, AvatarFallback, AvatarImage } from "@workspace/ui-web/avatar";
import { Button } from "@workspace/ui-web/button";
import { Card, CardDescription, CardHeader } from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@workspace/ui-web/input-group";
import { Message, MessageContent } from "@workspace/ui-web/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@workspace/ui-web/message-scroller";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";

import { withDeadline } from "../../../../widget/src/deadline";
import { isIdentityMismatch } from "../../../../widget/src/identity";
import {
  createLatestGate,
  createRetryTarget,
  createWriteClock,
  isAgentAllowedInFrame,
  isCountryBlockedError,
  sameMessageIds,
  toHostedHistory,
} from "../lib/hosted-chat";
import {
  hostedConversationSchema,
  readBrandTheme,
  type HostedAgentPublic as HostedAgent,
} from "../lib/hosted-page";
import { createHostedSession } from "../lib/hosted-session";
import {
  createPreChatStore,
  preChatPayload,
  preChatRefusalFromResponse,
  validatePreChat,
} from "../lib/pre-chat";
import { ChatReplyAnnouncer, lastReply } from "./chat-reply-announcer";
import { FollowUpChips } from "./follow-up-chips";
import { HostedMessage } from "./hosted-message";
import { HostedPreChatForm } from "./hosted-pre-chat-form";
import { InteractiveChoices } from "./interactive-choices";

import type {
  CitationSource,
  Csat,
  Handling,
  HostedQuickReplies,
  HostedFollowUps,
} from "../lib/hosted-chat";
import type {
  PreChatErrors,
  PreChatField,
  PreChatValues,
} from "../lib/pre-chat";
import type { UIMessage } from "ai";
import type { KeyboardEvent } from "react";

// Must match PUBLIC_MESSAGE_MAX_CHARS in packages/api chat/service.ts.
const MAX_MESSAGE_CHARS = 4000;
const subscribeNothing = () => () => undefined;
const focusOnMount = (element: HTMLElement | null) => element?.focus();
// Staff replies arrive by polling: quick while a teammate is asked for or
// answering, slower otherwise (a takeover or an appointment notice can still
// land on an AI-handled conversation).
const POLL_HANDOFF_MS = 4000;
const POLL_IDLE_MS = 15_000;
// Same deadline as the widget's history read.
const HISTORY_READ_TIMEOUT_MS = 10_000;

/**
 * This device can no longer use its conversation: the token expired, or staff
 * linked the visitor to a signed-in customer, whose identity this page never
 * has (409). The next message starts a new conversation.
 */
const isSessionRefused = async (res: Response) =>
  res.status === 401 || (await isIdentityMismatch(res));

function HostedChatSession({
  agent,
  isRestart,
  onStartOver,
}: {
  agent: HostedAgent;
  /** The visitor just started over: the composer takes the focus. */
  isRestart: boolean;
  onStartOver: (byVisitor: boolean) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  // Server notices (a timed-out turn) follow this page's language.
  const locale = i18n.language;
  // Read by the transport and the polls: always the newest token.
  const [session] = useState(() => createHostedSession(agent.id));

  const [input, setInput] = useState("");
  const [visitorEmail, setVisitorEmail] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [visitorToken, setVisitorToken] = useState<string | null>(null);
  const [handling, setHandling] = useState<Handling>("ai");
  const [humanIds, setHumanIds] = useState<ReadonlySet<string>>(new Set());
  const [csat, setCsat] = useState<Csat | null>(null);
  const [isRating, setIsRating] = useState(false);
  const [csatError, setCsatError] = useState(false);
  const [csatClock] = useState(createWriteClock);
  // Overlapping reads (poll, post-turn, escalate): a superseded snapshot
  // must not bring back an older handoff state or transcript.
  const [historyGate] = useState(createLatestGate);
  // Read by the transport's fetch: Retry answers a stored turn by id.
  const [retryTarget] = useState(createRetryTarget);
  // Staff replies that arrive by polling are announced once (screen readers).
  const [staffAnnouncement, setStaffAnnouncement] = useState("");
  const seenHumanIds = useRef<{
    convId: string;
    ids: ReadonlySet<string>;
  } | null>(null);
  const [isEscalating, setIsEscalating] = useState(false);
  const [escalateError, setEscalateError] = useState<string | null>(null);
  const visitorEmailRef = useRef<HTMLInputElement>(null);
  const [turnSources, setTurnSources] = useState<CitationSource[][]>([]);
  // A reply's choices under the newest reply (tap sends the label): a
  // flow's buttons, or the AI's buttons, list or cards (issue #510).
  const [quickReplies, setQuickReplies] = useState<HostedQuickReplies | null>(
    null,
  );
  // Follow-up replies for the newest AI answer (issue #101).
  const [followUps, setFollowUps] = useState<HostedFollowUps | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [isAskingRestart, setIsAskingRestart] = useState(false);
  const restartRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isRestart) composerRef.current?.focus();
  }, [isRestart]);
  const [selectedCitation, setSelectedCitation] =
    useState<CitationSource | null>(null);
  // Pre-chat form: the visitor's answers, sent with the first message of
  // each new conversation (kept in memory only). The server's 422 carries
  // the owner's current form, which then replaces the one loaded here.
  const [serverFields, setServerFields] = useState<PreChatField[] | null>(null);
  const preChatFields = serverFields ?? agent.preChatForm?.fields ?? [];
  const [preChat, setPreChat] = useState<PreChatValues | null>(null);
  // What the visitor typed last, so a reopened form is not blank.
  const [preChatDraft, setPreChatDraft] = useState<PreChatValues>({});
  // Read by the transport's fetch, so not React state.
  const [preChatBox] = useState(createPreChatStore);
  const [preChatErrors, setPreChatErrors] = useState<PreChatErrors>({});
  // The server refused the first message for a form field: resend it once
  // the form is filled again.
  const [resendAfterForm, setResendAfterForm] = useState(false);
  // A stored conversation is being restored: no form until that settles.
  const [pendingHistory, setPendingHistory] = useState(
    () => session.get() !== null,
  );
  // Match the server's greeting during hydration, then restore the history.
  const isRestoring = useSyncExternalStore(
    subscribeNothing,
    () => pendingHistory,
    () => false,
  );

  const clearSession = useCallback(() => {
    setConversationId(null);
    setVisitorToken(null);
    setHandling("ai");
    setCsat(null);
    setFollowUps(null);
    setIsAskingRestart(false);
    session.drop();
  }, [session]);

  const startOver = useCallback(
    (byVisitor: boolean) => {
      session.forget();
      onStartOver(byVisitor);
    },
    [session, onStartOver],
  );
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (session.isForgottenBy(event)) startOver(false);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [session, startOver]);

  const fetchHistory = useCallback(
    async (convId: string, token: string): Promise<UIMessage[]> => {
      // The session holds the newest token for this conversation (re-issued
      // on reads and turns); callers may still hold an older copy.
      const isCurrent = () => session.get()?.conversationId === convId;
      const sentToken = (isCurrent() && session.get()?.token) || token;
      const csatReadAt = csatClock.readStarted();
      const readId = historyGate.begin();
      // A stalled read must not stall polling: 10 s for headers and body.
      const res = await withDeadline(
        HISTORY_READ_TIMEOUT_MS,
        async (signal) => {
          const raw = await fetch(
            `/api/widget/${encodeURIComponent(agent.id)}/conversations/${encodeURIComponent(convId)}/messages${
              // Nobody is looking: staff replies in it are not seen yet.
              document.hidden ? "?seen=0" : ""
            }`,
            { headers: { "X-Visitor-Token": sentToken }, signal },
          );
          return new Response(await raw.text(), {
            status: raw.status,
            headers: raw.headers,
          });
        },
      );
      if (res.status === 404 || (await isSessionRefused(res))) {
        // Only drop the credentials that failed, not a session started since.
        if (isCurrent() && session.get()?.token === sentToken) clearSession();
        return [];
      }
      if (!res.ok) return [];
      const freshToken = res.headers.get("X-Visitor-Token");
      if (freshToken && isCurrent()) {
        setVisitorToken(freshToken);
        session.save(convId, freshToken);
      }
      const history = toHostedHistory(await res.json());
      if (!history || !historyGate.isLatest(readId)) return [];

      setHandling(history.handling);
      setHumanIds(history.humanIds);
      if (csatClock.isCurrent(csatReadAt)) setCsat(history.csat);
      // Only replies new to this conversation since the last read; the first
      // read (restored history) announces nothing.
      const seen =
        seenHumanIds.current?.convId === convId
          ? seenHumanIds.current.ids
          : null;
      seenHumanIds.current = { convId, ids: history.humanIds };
      const arrived = seen
        ? history.messages.filter(
            (m) => history.humanIds.has(m.id) && !seen.has(m.id),
          )
        : [];
      if (arrived.length > 0) {
        setStaffAnnouncement(
          arrived
            .map(
              (m) =>
                `${t("agents.hostedTeamMember")}: ${m.parts
                  .map((part) => (part.type === "text" ? part.text : ""))
                  .join("")}`,
            )
            .join(" "),
        );
      }
      setTurnSources(history.sourcesByReply);
      setQuickReplies(history.quickReplies);
      setFollowUps(history.followUps);
      const latestTurnSources =
        [...history.sourcesByReply].reverse().find((list) => list.length > 0) ??
        [];
      setSelectedCitation((prev) => prev ?? latestTurnSources[0] ?? null);
      return history.messages;
    },
    [agent.id, clearSession, csatClock, historyGate, session, t],
  );

  const transport = useMemo(() => {
    const customFetch: typeof fetch = async (url, init) => {
      const current = session.get();
      const currentConvId = current?.conversationId ?? null;
      const currentToken = current?.token ?? null;

      const nextHeaders = new Headers(init?.headers);
      if (currentToken) {
        nextHeaders.set("X-Visitor-Token", currentToken);
      }

      let nextInit: RequestInit = {
        ...init,
        headers: nextHeaders,
      };
      if (init?.body && typeof init.body === "string") {
        try {
          const parsedBody = z
            .record(z.string(), z.unknown())
            .parse(JSON.parse(init.body));
          nextInit = {
            ...nextInit,
            body: JSON.stringify({
              ...parsedBody,
              // The server keeps the conversation history; send only the new turn.
              messages: Array.isArray(parsedBody.messages)
                ? parsedBody.messages.slice(-1)
                : parsedBody.messages,
              conversationId: currentConvId ?? undefined,
              // A turn stored before its stream broke is not stored again.
              retryOfMessageId: retryTarget.forRequest(
                parsedBody.trigger,
                currentConvId,
              ),
              visitorId: session.visitorId(),
              channel: "hosted",
              // Pre-chat answers until the server confirms them (a failed
              // save is retried on the next turn).
              visitor: preChatBox.toSend() ?? undefined,
            }),
          };
        } catch {
          nextInit = { ...init, headers: nextHeaders };
        }
      }

      const res = await fetch(url, nextInit);
      if (res.status === 422) {
        const refused = preChatRefusalFromResponse(
          await res
            .clone()
            .json()
            .catch(() => null),
        );
        if (refused) {
          setServerFields(refused.fields);
          preChatBox.set(null);
          setPreChat(null);
          setPreChatErrors(refused.errors);
          setResendAfterForm(true);
          return res;
        }
      }
      if (res.headers.get("X-Pre-Chat-Stored") === "true") {
        preChatBox.markStored();
      }
      if (currentConvId && (await isSessionRefused(res))) {
        // Start a new conversation once, with the same message.
        clearSession();
        preChatBox.resend();
        return customFetch(url, init);
      }
      const headerConvId = res.headers.get("X-Conversation-Id");
      const headerToken = res.headers.get("X-Visitor-Token");
      retryTarget.record(headerConvId, res.headers.get("X-Visitor-Message-Id"));
      if (headerConvId) setConversationId(headerConvId);
      if (headerToken) setVisitorToken(headerToken);
      const token = headerToken ?? currentToken;
      if (headerConvId && token) session.save(headerConvId, token);
      if (res.headers.get("X-Escalated") === "true") {
        // The next read says who owns it now.
        setHandling((prev) => (prev === "ai" ? "waiting" : prev));
      }
      return res;
    };

    return new DefaultChatTransport({
      api: `/api/widget/${encodeURIComponent(agent.id)}/chat/stream`,
      fetch: customFetch,
      body: {
        channel: "hosted",
        locale,
      },
    });
  }, [agent.id, clearSession, session, locale, preChatBox, retryTarget]);

  const { messages, setMessages, sendMessage, status, error, regenerate } =
    useChat({
      transport,
      onFinish: async () => {
        const active = session.get();
        if (active) {
          // A failed read keeps what is shown; the next poll restores it.
          const hydrated = await fetchHistory(
            active.conversationId,
            active.token,
          ).catch(() => []);
          if (hydrated.length > 0) {
            setMessages(hydrated);
          }
        }
      },
    });

  useEffect(() => {
    const saved = session.get();
    if (!saved) return;

    let cancelled = false;
    async function hydrate(convId: string, token: string) {
      let hydrated: UIMessage[] = [];
      try {
        hydrated = await fetchHistory(convId, token);
      } catch {
        // Slow or offline: keep the stored conversation so polling restores
        // it later.
      } finally {
        if (!cancelled) setPendingHistory(false);
      }
      if (cancelled) return;
      // Gone only if the server refused it (fetchHistory drops it then); a
      // server error or a dropped connection keeps the visitor's thread.
      const kept = session.get();
      if (kept?.conversationId === convId) {
        setConversationId(convId);
        setVisitorToken(kept.token);
        if (hydrated.length > 0) setMessages(hydrated);
      }
    }
    void hydrate(saved.conversationId, saved.token);

    return () => {
      cancelled = true;
    };
  }, [session, fetchHistory, setMessages]);

  // A poll must not replace the list while a turn is in flight: the local
  // copy of that turn is not stored yet.
  const chatStatusRef = useRef(status);
  useEffect(() => {
    chatStatusRef.current = status;
  }, [status]);
  const isChatIdle = useCallback(
    () =>
      chatStatusRef.current === "ready" || chatStatusRef.current === "error",
    [],
  );

  useEffect(() => {
    if (!conversationId || !visitorToken) return;
    const convId = conversationId;
    const delay =
      handling === "waiting" || handling === "human"
        ? POLL_HANDOFF_MS
        : POLL_IDLE_MS;
    let cancelled = false;
    let timer: number | undefined;
    async function poll() {
      try {
        if (!document.hidden && isChatIdle()) {
          const token = session.get()?.token ?? visitorToken ?? "";
          const hydrated = await fetchHistory(convId, token);
          if (!cancelled && hydrated.length > 0 && isChatIdle()) {
            setMessages((prev) =>
              sameMessageIds(prev, hydrated) ? prev : hydrated,
            );
          }
        }
      } catch {
        // Offline or a dropped connection: try again on the next tick.
      } finally {
        if (!cancelled) timer = window.setTimeout(() => void poll(), delay);
      }
    }
    timer = window.setTimeout(() => void poll(), delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    handling,
    conversationId,
    visitorToken,
    fetchHistory,
    isChatIdle,
    setMessages,
    session,
  ]);

  const messagesToDisplay = useMemo(
    () => messages.filter((m) => m.role === "assistant" || m.role === "user"),
    [messages],
  );
  // Sources are stored in reply order, including staff replies. Index once
  // per update instead of recounting the transcript for every bubble.
  const sourcesById = useMemo(() => {
    const sources = new Map<string, CitationSource[]>();
    let turn = 0;
    for (const message of messagesToDisplay) {
      if (message.role === "assistant") {
        sources.set(message.id, turnSources[turn++] ?? []);
      }
    }
    return sources;
  }, [messagesToDisplay, turnSources]);
  const isLoading = ["submitted", "streaming"].includes(status);
  // Refused by the agent's country rule: retrying cannot help.
  const isCountryBlocked = isCountryBlockedError(error);

  const isOverLimit = input.trim().length > MAX_MESSAGE_CHARS;
  // Only under the answer they follow, while the AI answers and no turn runs.
  const followUpList =
    followUps &&
    !isLoading &&
    handling === "ai" &&
    messagesToDisplay.at(-1)?.id === followUps.messageId
      ? followUps.suggestions
      : [];

  const submit = (text: string, source: "composer" | "suggestion") => {
    const value = text.trim();
    // Keep an over-limit draft editable instead of sending it.
    if (!value || isLoading || isEscalating || value.length > MAX_MESSAGE_CHARS)
      return;
    // Buttons disappear or become disabled during a turn. Return focus
    // without scrolling the transcript, and clear only what was sent.
    composerRef.current?.focus({ preventScroll: true });
    setEscalateError(null);
    void sendMessage({ text: value });
    if (source === "composer") setInput("");
  };
  const sendDraft = () => submit(input, "composer");
  const pickSuggestion = (text: string) => submit(text, "suggestion");

  const emailError = t("agents.preChat.errors.email.invalid");
  const isEmailRefused = escalateError === emailError;

  const handleEscalate = async () => {
    if (isEscalating || isLoading || handling !== "ai") return;
    // Before the first turn: a refused email would leave a request for a
    // person that the team is never told about.
    const email = visitorEmail.trim();
    if (email && !z.email().safeParse(email).success) {
      setEscalateError(emailError);
      visitorEmailRef.current?.focus();
      return;
    }
    setIsEscalating(true);
    setEscalateError(null);
    try {
      // The first turn establishes the visitor session. Keep the visitor's
      // unsent composer text private, then use the normal handoff endpoint.
      let id = conversationId;
      let token = visitorToken;
      if (!id && !token) {
        await sendMessage(
          { text: t("agents.hostedSuggestedContact") },
          { body: { requestHandoff: true } },
        );
        const started = session.get();
        id = started?.conversationId ?? null;
        token = started?.token ?? null;
      }
      if (!id || !token) {
        setEscalateError(t("agents.escalateError"));
        return;
      }
      const res = await withDeadline(10_000, (signal) =>
        fetch(
          `/api/widget/${encodeURIComponent(agent.id)}/conversations/${encodeURIComponent(id)}/escalate`,
          {
            method: "POST",
            signal,
            headers: {
              "content-type": "application/json",
              "X-Visitor-Token": token,
            },
            body: JSON.stringify({
              reason: "user_request",
              visitorEmail: email || undefined,
            }),
          },
        ),
      );
      if (session.get()?.token === token && (await isSessionRefused(res))) {
        // The next message starts a new conversation, so this is not shown
        // as an error.
        clearSession();
        return;
      }
      if (!res.ok) {
        setEscalateError(t("agents.escalateError"));
        return;
      }
      setHandling((prev) => (prev === "ai" ? "waiting" : prev));
      const hydrated = await fetchHistory(id, token).catch(() => []);
      if (hydrated.length > 0) {
        setMessages(hydrated);
      }
    } catch {
      setEscalateError(t("agents.escalateError"));
    } finally {
      setIsEscalating(false);
    }
  };

  const handleCsat = async (rating: Csat) => {
    if (!conversationId || isRating || rating === csat) return;
    const token = session.get()?.token ?? visitorToken ?? "";
    setIsRating(true);
    setCsatError(false);
    try {
      const res = await fetch(
        `/api/widget/${encodeURIComponent(agent.id)}/conversations/${encodeURIComponent(conversationId)}/csat`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "X-Visitor-Token": token,
          },
          body: JSON.stringify({ rating }),
        },
      );
      if (session.get()?.token === token && (await isSessionRefused(res))) {
        clearSession();
        return;
      }
      if (res.status === 409) {
        // Reopened meanwhile: the fresh read hides the prompt.
        const hydrated = await fetchHistory(conversationId, token);
        // Never over a turn in flight: its local copy is not stored yet.
        if (hydrated.length > 0 && isChatIdle()) setMessages(hydrated);
        return;
      }
      if (!res.ok) {
        setCsatError(true);
        return;
      }
      setCsat(rating);
      csatClock.wrote();
    } catch {
      setCsatError(true);
    } finally {
      setIsRating(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      sendDraft();
    }
  };

  const prompts = [
    ...new Set(
      agent.suggestedPrompts?.map((prompt) => prompt.trim()).filter(Boolean),
    ),
  ];
  if (!prompts.length) prompts.push(t("agents.hostedSuggestedHelp"));
  const needsPreChat =
    preChatFields.length > 0 && !preChat && !conversationId && !isRestoring;

  const submitPreChat = (values: PreChatValues): PreChatErrors | null => {
    setPreChatDraft(values);
    const errors = validatePreChat(preChatFields, values);
    if (Object.keys(errors).length > 0) return errors;
    const payload = preChatPayload(preChatFields, values);
    preChatBox.set(payload);
    setPreChat(payload);
    setPreChatErrors({});
    if (resendAfterForm) {
      setResendAfterForm(false);
      // The refused first message is still the last one: send it again.
      void regenerate();
    }
    return null;
  };

  const canEscalate =
    !isRestoring && !needsPreChat && !isCountryBlocked && handling === "ai";

  return (
    <div
      className="flex h-dvh min-h-[22rem] w-full flex-col"
      style={readBrandTheme(agent.branding?.primaryColor)}
    >
      {/* Slim full-width bar: the business, then the chat fills the page. */}
      <header className="bg-card shrink-0 border-be">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-2.5 sm:px-6">
          {/* The business's logo, or its brand colour behind a chat mark. */}
          <span
            aria-hidden
            className="bg-primary text-primary-foreground flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg"
          >
            {agent.branding?.avatarUrl ? (
              <Avatar className="size-full rounded-none after:hidden">
                <AvatarImage src={agent.branding.avatarUrl} alt="" />
                <AvatarFallback className="bg-primary text-primary-foreground rounded-none">
                  <Icons.MessageCircle className="size-5" />
                </AvatarFallback>
              </Avatar>
            ) : (
              <Icons.MessageCircle className="size-5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h1
                dir="auto"
                className="font-heading truncate text-base leading-normal font-bold sm:text-lg"
              >
                {agent.name}
              </h1>
              {/* AI disclosure is mandatory (BRAND §7.1.7). */}
              <span className="bg-ai text-ai-foreground shrink-0 rounded-full px-2.5 py-1 text-xs font-medium">
                {t("agents.hostedAiChip")}
              </span>
            </div>
            {agent.description ? (
              <p
                dir="auto"
                className="text-muted-foreground line-clamp-1 text-xs"
              >
                {agent.description}
              </p>
            ) : null}
          </div>
          {conversationId && !isAskingRestart ? (
            <Button
              ref={restartRef}
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 shrink-0"
              onClick={() => setIsAskingRestart(true)}
            >
              <Icons.Plus aria-hidden className="size-4" />
              {t("agents.hostedNew")}
            </Button>
          ) : null}
        </div>
        {/* The device keeps the conversation: this is how the next person on
            a shared one starts without it. */}
        {conversationId && isAskingRestart ? (
          <div
            role="group"
            aria-labelledby="hosted-restart-label"
            className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 px-4 pb-2.5 sm:px-6"
          >
            <p id="hosted-restart-label" className="basis-full text-sm">
              {t("agents.hostedNewConfirm")}
            </p>
            <Button
              // The button that opened this is gone: focus moves here.
              ref={focusOnMount}
              type="button"
              size="sm"
              className="min-h-11"
              aria-describedby="hosted-restart-label"
              onClick={() => startOver(true)}
            >
              {t("agents.hostedNewStart")}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11"
              onClick={() => {
                flushSync(() => setIsAskingRestart(false));
                restartRef.current?.focus();
              }}
            >
              {t("agents.hostedNewKeep")}
            </Button>
          </div>
        ) : null}
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-3 px-4 pt-3 pb-3 sm:px-6">
        <div
          role="status"
          hidden={handling !== "waiting" && handling !== "human"}
          className="bg-secondary text-secondary-foreground flex items-start gap-2 rounded-lg px-3 py-2 text-xs"
        >
          <Icons.Headset aria-hidden className="text-warning size-4 shrink-0" />
          <span>
            {handling === "waiting"
              ? t("agents.hostedWaitingBanner")
              : handling === "human"
                ? t("agents.escalatedBanner")
                : null}
          </span>
        </div>

        <p className="sr-only" aria-live="polite">
          {staffAnnouncement}
        </p>
        <ChatReplyAnnouncer
          reply={lastReply(messagesToDisplay)}
          isStreaming={isLoading}
          hasError={status === "error"}
        />

        {escalateError && (
          <div
            id="hosted-escalate-error"
            role="alert"
            className="border-destructive/50 bg-destructive/10 text-destructive rounded-lg border px-4 py-2 text-xs"
          >
            {escalateError}
          </div>
        )}

        {error && !resendAfterForm && (
          <div
            role="alert"
            className="border-destructive/50 bg-destructive/10 text-destructive flex items-center justify-between gap-3 rounded-lg border px-4 py-2 text-sm"
          >
            <span>
              {isCountryBlocked
                ? t("agents.hostedCountryBlocked")
                : t("agents.hostedSendError")}
            </span>
            {!isCountryBlocked && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  composerRef.current?.focus({ preventScroll: true });
                  void regenerate();
                }}
              >
                {t("agents.retry")}
              </Button>
            )}
          </div>
        )}

        {needsPreChat ? (
          <HostedPreChatForm
            fields={preChatFields}
            initial={preChatDraft}
            serverErrors={preChatErrors}
            privacyHref={`/${locale}${pathsConfig.marketing.legal("privacy-policy")}`}
            onSubmit={submitPreChat}
          />
        ) : (
          <>
            {/* Show the server-rendered greeting immediately. The transcript
                waits for its scroll position and only mounts when needed. */}
            {messagesToDisplay.length === 0 && !isLoading && !isRestoring ? (
              <div className="flex min-h-36 flex-1 flex-col overflow-y-auto [@media(max-height:32rem)]:min-h-28">
                <div
                  data-slot="hosted-empty"
                  className="mx-auto my-auto flex w-full max-w-xl flex-col items-center gap-5 px-1 py-4 [@media(max-height:32rem)]:gap-2 [@media(max-height:32rem)]:py-2"
                >
                  <div className="flex flex-col items-center gap-3 text-center">
                    <span
                      aria-hidden
                      className="bg-primary text-primary-foreground relative mb-1 flex h-10 w-12 items-center justify-center rounded-xl rounded-es-none shadow-sm [@media(max-height:32rem)]:hidden"
                    >
                      <Icons.Ellipsis className="size-6" />
                      <span className="border-background bg-primary/20 absolute -end-2 -top-2 size-4 rounded-full border-2" />
                    </span>
                    <h2 className="font-heading text-2xl font-bold text-balance sm:text-3xl">
                      {t("agents.hostedGreeting")}
                    </h2>
                  </div>
                  <div className="flex w-full flex-col items-center gap-2">
                    {prompts.map((promptText) => (
                      <Button
                        key={promptText}
                        type="button"
                        variant="outline"
                        data-slot="prompt-chip"
                        className="group h-auto min-h-12 w-full max-w-md justify-between gap-3 rounded-xl px-4 py-3 text-start whitespace-normal"
                        onClick={() => pickSuggestion(promptText)}
                      >
                        <span dir="auto" className="min-w-0 wrap-anywhere">
                          {promptText}
                        </span>
                        <Icons.ArrowUpRight
                          aria-hidden
                          className="text-muted-foreground group-hover:text-foreground size-4 shrink-0 rtl:-scale-x-100"
                        />
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <MessageScrollerProvider autoScroll>
                <MessageScroller className="min-h-36 flex-1">
                  <MessageScrollerViewport
                    role="region"
                    aria-label={t("agents.hostedTranscript")}
                  >
                    <MessageScrollerContent className="gap-4 py-2">
                      {messagesToDisplay.map((msg) => {
                        const isUser = msg.role === "user";
                        const isHuman = humanIds.has(msg.id);
                        const msgSources = sourcesById.get(msg.id) ?? [];
                        const text = msg.parts
                          .filter((part) => part.type === "text")
                          .map((part) => part.text)
                          .join("");

                        return (
                          <MessageScrollerItem
                            key={msg.id}
                            messageId={msg.id}
                            scrollAnchor={isUser}
                          >
                            <Message align={isUser ? "end" : "start"}>
                              <MessageContent>
                                {isHuman ? (
                                  <span className="text-muted-foreground text-xs font-medium">
                                    {t("agents.hostedTeamMember")}
                                  </span>
                                ) : null}
                                <HostedMessage
                                  text={text}
                                  isUser={isUser}
                                  isHuman={isHuman}
                                />
                                {!isUser && msgSources.length > 0 && (
                                  <div className="mt-1 flex flex-wrap gap-1.5">
                                    {msgSources.map((src) => {
                                      const isSelected =
                                        selectedCitation?.id === src.id;
                                      return (
                                        <Button
                                          key={src.id}
                                          type="button"
                                          size="xs"
                                          data-slot="source-chip"
                                          // The Mirsal source pill (#271): a
                                          // book, then [n] and the name.
                                          className="max-w-full rounded-full"
                                          aria-pressed={isSelected}
                                          variant={
                                            isSelected ? "default" : "outline"
                                          }
                                          onClick={() =>
                                            setSelectedCitation(
                                              isSelected ? null : src,
                                            )
                                          }
                                        >
                                          <Icons.BookOpen aria-hidden />
                                          <bdi className="tabular-nums">{`[${src.citationIndex}]`}</bdi>
                                          <bdi className="truncate">
                                            {src.sourceName ?? ""}
                                          </bdi>
                                          {src.pageNumber ? (
                                            <span className="opacity-80">
                                              {t("agents.hostedCitationPage", {
                                                page: src.pageNumber,
                                              })}
                                            </span>
                                          ) : null}
                                        </Button>
                                      );
                                    })}
                                  </div>
                                )}
                              </MessageContent>
                            </Message>
                          </MessageScrollerItem>
                        );
                      })}
                      {!isLoading &&
                      quickReplies &&
                      messagesToDisplay.at(-1)?.id ===
                        quickReplies.messageId ? (
                        <InteractiveChoices
                          label={t("agents.hostedQuickReplies")}
                          viewLabel={t("agents.hostedChoiceView")}
                          buttons={quickReplies.buttons}
                          interactive={quickReplies.interactive}
                          onPick={pickSuggestion}
                        />
                      ) : null}
                    </MessageScrollerContent>
                  </MessageScrollerViewport>
                  <MessageScrollerButton label={t("agents.scrollToLatest")} />
                </MessageScroller>
              </MessageScrollerProvider>
            )}

            <FollowUpChips
              label={t("agents.hostedFollowUps")}
              suggestions={followUpList}
              onPick={pickSuggestion}
            />

            {handling === "resolved" && conversationId ? (
              <div
                role="group"
                aria-labelledby="hosted-csat-label"
                aria-busy={isRating}
                className="bg-card flex flex-wrap items-center gap-2 rounded-lg border px-4 py-3"
              >
                <p
                  id="hosted-csat-label"
                  aria-live="polite"
                  className="basis-full text-sm"
                >
                  {csat
                    ? t("agents.hostedCsatThanks")
                    : t("agents.hostedCsatAsk")}
                </p>
                {(["up", "down"] as const).map((rating) => {
                  const ThumbIcon =
                    rating === "up" ? Icons.ThumbsUp : Icons.ThumbsDown;
                  return (
                    <Button
                      key={rating}
                      type="button"
                      size="sm"
                      variant={csat === rating ? "default" : "outline"}
                      aria-pressed={csat === rating}
                      onClick={() => void handleCsat(rating)}
                    >
                      <ThumbIcon className="me-1.5 size-4" />
                      {rating === "up"
                        ? t("agents.hostedCsatUp")
                        : t("agents.hostedCsatDown")}
                    </Button>
                  );
                })}
                {csatError ? (
                  <p
                    role="alert"
                    className="text-destructive basis-full text-xs"
                  >
                    {t("agents.hostedCsatError")}
                  </p>
                ) : null}
              </div>
            ) : null}

            {selectedCitation && (
              <figure className="bg-card flex flex-col gap-1.5 rounded-lg border px-3 py-2">
                <figcaption className="flex items-center gap-2">
                  <Icons.BookOpen
                    aria-hidden
                    className="text-info size-4 shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium">
                    {selectedCitation.sourceName
                      ? `${t("agents.citationsHeading")} — ${selectedCitation.sourceName}`
                      : t("agents.citationsHeading")}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("agents.hostedCloseCitation")}
                    onClick={() => setSelectedCitation(null)}
                  >
                    <Icons.X className="size-4" />
                  </Button>
                </figcaption>
                <blockquote
                  dir="auto"
                  // A long quote scrolls, so it takes focus for keyboard users
                  // (WCAG 2.1.1, axe scrollable-region-focusable), as the
                  // inbox thread log does.
                  // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
                  tabIndex={0}
                  className="text-muted-foreground max-h-40 overflow-y-auto border-s-2 ps-2 text-xs"
                >
                  {selectedCitation.quotedContent}
                </blockquote>
              </figure>
            )}

            {canEscalate ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  ref={visitorEmailRef}
                  type="email"
                  name="email"
                  autoComplete="email"
                  // LTR only once typed: an empty field keeps the page
                  // direction so a localized placeholder renders correctly.
                  dir={visitorEmail ? "ltr" : undefined}
                  aria-label={t("agents.hostedEmailLabel")}
                  aria-invalid={isEmailRefused || undefined}
                  aria-describedby={
                    isEmailRefused ? "hosted-escalate-error" : undefined
                  }
                  placeholder={t("agents.hostedEmailPlaceholder")}
                  className="h-11 min-w-0 flex-1 basis-48 text-base sm:max-w-64 sm:text-sm"
                  value={visitorEmail}
                  onChange={(e) => {
                    setVisitorEmail(e.target.value);
                    setEscalateError(null);
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11 rounded-full"
                  disabled={isEscalating || isLoading}
                  onClick={() => void handleEscalate()}
                >
                  <Icons.Headset aria-hidden className="size-4" />
                  {isEscalating
                    ? t("agents.escalating")
                    : t("agents.talkToHuman")}
                </Button>
              </div>
            ) : null}

            <InputGroup className="bg-card rounded-xl p-1 shadow-sm">
              <InputGroupTextarea
                ref={composerRef}
                rows={1}
                dir={input ? "auto" : undefined}
                className="max-h-32 min-h-11 py-3 text-base sm:text-sm"
                aria-label={t("agents.hostedMessageLabel")}
                placeholder={t("agents.hostedMessagePlaceholder")}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                aria-invalid={isOverLimit || undefined}
                aria-describedby={
                  isOverLimit ? "hosted-message-limit" : undefined
                }
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  aria-label={t("agents.sendMessage")}
                  variant="default"
                  size="icon-sm"
                  className="size-11 rounded-lg"
                  disabled={
                    !input.trim() || isLoading || isEscalating || isOverLimit
                  }
                  onClick={sendDraft}
                >
                  <Icons.SendHorizontal
                    aria-hidden
                    className="size-4 rtl:-scale-x-100"
                  />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            {isOverLimit ? (
              <p
                id="hosted-message-limit"
                role="alert"
                className="text-destructive text-xs"
              >
                {t("agents.hostedMessageTooLong", { max: MAX_MESSAGE_CHARS })}
              </p>
            ) : null}
          </>
        )}

        {agent.branding?.showPoweredBy !== false ? (
          <p className="text-muted-foreground flex items-center justify-center gap-1 text-xs">
            <Icons.Logo aria-hidden className="size-3 shrink-0" />
            {t("agents.poweredByBaynun")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function HostedChatView({
  initialAgent,
  slug,
  workspaceSlug,
  frameAgentId,
}: {
  initialAgent?: HostedAgent;
  slug: string;
  /** Agent slugs are unique per workspace only, so links always carry it. */
  workspaceSlug: string;
  /**
   * The agent whose allowed domains the page's `frame-ancestors` lists (set
   * by the proxy). Any other agent the slug resolves to now is not shown.
   */
  frameAgentId?: string;
}) {
  const { t } = useTranslation("dashboard");
  const [fetchedAgent, setAgent] = useState<HostedAgent | null>(null);
  const agent = initialAgent ?? fetchedAgent;
  const [isLoading, setIsLoading] = useState(!initialAgent);
  const [notFoundState, setNotFoundState] = useState(false);
  const [restart, setRestart] = useState({ count: 0, byVisitor: false });
  const startOver = useCallback(
    (byVisitor: boolean) =>
      setRestart((prev) => ({ count: prev.count + 1, byVisitor })),
    [],
  );

  useEffect(() => {
    // The demo route has no server bootstrap. It still uses the public API.
    if (initialAgent) return;
    let cancelled = false;
    async function loadAgent() {
      setIsLoading(true);
      setNotFoundState(false);
      try {
        const res = await fetch(
          `/api/widget/by-workspace/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(slug)}`,
        );
        if (!res.ok) {
          if (!cancelled) setNotFoundState(true);
          return;
        }
        const parsed = hostedConversationSchema.safeParse(await res.json());
        if (
          !parsed.success ||
          !isAgentAllowedInFrame(frameAgentId, parsed.data.agent.id)
        ) {
          if (!cancelled) setNotFoundState(true);
          return;
        }
        if (!cancelled) setAgent(parsed.data.agent);
      } catch {
        if (!cancelled) setNotFoundState(true);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    void loadAgent();

    return () => {
      cancelled = true;
    };
  }, [slug, workspaceSlug, frameAgentId, initialAgent]);

  if (!initialAgent && isLoading) {
    return <HostedChatSkeleton />;
  }

  if (
    (!initialAgent && notFoundState) ||
    !agent ||
    !isAgentAllowedInFrame(frameAgentId, agent.id)
  ) {
    return (
      <Card className="mx-auto mt-12 w-[calc(100%-2rem)] max-w-md text-center">
        <CardHeader>
          <h1 className="font-heading flex items-center justify-center gap-2 text-xl font-semibold">
            <Icons.AlertTriangle className="size-5" />
            {t("agents.hostedNotFoundTitle")}
          </h1>
          <CardDescription>
            {t("agents.hostedNotFoundDescription")}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <HostedChatSession
      // Starting over is a new session: nothing of the old one stays on screen.
      key={restart.count}
      agent={agent}
      isRestart={restart.byVisitor}
      onStartOver={startOver}
    />
  );
}

/** The page's shape while the agent loads: bar, then the composer. */
export function HostedChatSkeleton() {
  return (
    <div className="flex h-dvh min-h-[22rem] w-full flex-col">
      <div className="bg-card border-be">
        <div className="mx-auto flex w-full max-w-3xl items-center gap-3 px-4 py-2.5 sm:px-6">
          <Skeleton className="size-10 rounded-lg" />
          <Skeleton className="h-5 w-40" />
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-end gap-3 px-4 pb-3 sm:px-6">
        <Skeleton className="h-12 w-full rounded-xl" />
      </div>
    </div>
  );
}
