"use client";

import { useChat } from "@ai-sdk/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useTranslation } from "@workspace/i18n";

import {
  createRetryTarget,
  isCountryBlockedError,
  sameMessageIds,
} from "../lib/hosted-chat";
import { createHostedSession } from "../lib/hosted-session";
import {
  createPreChatStore,
  preChatPayload,
  validatePreChat,
} from "../lib/pre-chat";
import { useHostedConversation } from "./hosted-conversation";
import { createHostedTransport } from "./hosted-transport";

import type { CitationSource } from "../lib/hosted-chat";
import type { HostedAgentPublic as HostedAgent } from "../lib/hosted-page";
import type {
  PreChatErrors,
  PreChatField,
  PreChatValues,
} from "../lib/pre-chat";
import type { UIMessage } from "ai";

const subscribeNothing = () => () => undefined;
// Staff replies arrive by polling: quick while a teammate is asked for or
// answering, slower otherwise (a takeover or an appointment notice can still
// land on an AI-handled conversation).
const POLL_HANDOFF_MS = 4000;
const POLL_IDLE_MS = 15_000;

export type HostedChat = ReturnType<typeof useHostedChat>;

/** One open hosted chat: its messages, who answers, and the pre-chat form. */
export function useHostedChat({
  agent,
  onStartOver,
}: {
  agent: HostedAgent;
  onStartOver: (byVisitor: boolean) => void;
}) {
  const { i18n } = useTranslation("dashboard");
  // Server notices (a timed-out turn) follow this page's language.
  const locale = i18n.language;
  // Read by the transport and the polls: always the newest token.
  const [session] = useState(() => createHostedSession(agent.id));
  const conversation = useHostedConversation(agent.id, session);
  const {
    conversationId,
    setConversationId,
    visitorToken,
    setVisitorToken,
    handling,
    setHandling,
    turnSources,
    clearSession,
    fetchHistory,
  } = conversation;
  // Read by the transport's fetch: Retry answers a stored turn by id.
  const [retryTarget] = useState(createRetryTarget);
  // Opening hours pass while the page is open: every AI turn says it anew.
  const [isClosed, setIsClosed] = useState(
    agent.businessHoursStatus?.isOpen === false,
  );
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

  const transport = useMemo(
    () =>
      createHostedTransport({
        agentId: agent.id,
        locale,
        session,
        preChatBox,
        retryTarget,
        onSessionRefused: clearSession,
        onPreChatRefused: (refused) => {
          setServerFields(refused.fields);
          preChatBox.set(null);
          setPreChat(null);
          setPreChatErrors(refused.errors);
          setResendAfterForm(true);
        },
        onConversation: (ids) => {
          if (ids.conversationId) setConversationId(ids.conversationId);
          if (ids.token) setVisitorToken(ids.token);
        },
        onEscalated: () =>
          // The next read says who owns it now.
          setHandling((prev) => (prev === "ai" ? "waiting" : prev)),
        onAiTurn: setIsClosed,
      }),
    [
      agent.id,
      clearSession,
      session,
      locale,
      preChatBox,
      retryTarget,
      setConversationId,
      setHandling,
      setVisitorToken,
    ],
  );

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
  }, [session, fetchHistory, setMessages, setConversationId, setVisitorToken]);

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

  const shownMessages = useMemo(
    () => messages.filter((m) => m.role === "assistant" || m.role === "user"),
    [messages],
  );
  // Sources are stored in reply order, including staff replies. Index once
  // per update instead of recounting the transcript for every bubble.
  const sourcesById = useMemo(() => {
    const sources = new Map<string, CitationSource[]>();
    let turn = 0;
    for (const message of shownMessages) {
      if (message.role === "assistant") {
        sources.set(message.id, turnSources[turn++] ?? []);
      }
    }
    return sources;
  }, [shownMessages, turnSources]);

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

  return {
    ...conversation,
    session,
    startOver,
    isRestoring,
    isClosed,
    /** AI and visitor messages, oldest first. */
    shownMessages,
    sourcesById,
    setMessages,
    sendMessage,
    regenerate,
    isChatIdle,
    status,
    /** The last turn failed; a refused pre-chat field is not a failure. */
    error: resendAfterForm ? undefined : error,
    isLoading: status === "submitted" || status === "streaming",
    /** Refused by the agent's country rule: retrying cannot help. */
    isCountryBlocked: isCountryBlockedError(error),
    needsPreChat,
    preChatFields,
    preChatDraft,
    preChatErrors,
    preChatEmail: preChat?.email,
    submitPreChat,
  };
}
