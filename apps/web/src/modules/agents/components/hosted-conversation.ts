"use client";

import { useCallback, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";

import { withDeadline } from "../../../../widget/src/deadline";
import { isIdentityMismatch } from "../../../../widget/src/identity";
import {
  createLatestGate,
  createWriteClock,
  toHostedHistory,
} from "../lib/hosted-chat";

import type {
  CitationSource,
  Csat,
  Handling,
  HostedFollowUps,
  HostedQuickReplies,
} from "../lib/hosted-chat";
import type { createHostedSession } from "../lib/hosted-session";
import type { UIMessage } from "ai";

// Same deadline as the widget's history read.
const HISTORY_READ_TIMEOUT_MS = 10_000;

export type HostedSession = ReturnType<typeof createHostedSession>;

/**
 * This device can no longer use its conversation: the token expired, or staff
 * linked the visitor to a signed-in customer, whose identity this page never
 * has (409). The next message starts a new conversation.
 */
export const isSessionRefused = async (res: Response) =>
  res.status === 401 || (await isIdentityMismatch(res));

/**
 * What the server knows about this conversation: who answers, the sources and
 * choices of its replies, and the visitor's rating. Read when the page opens,
 * after every turn, and by polling.
 */
export function useHostedConversation(agentId: string, session: HostedSession) {
  const { t } = useTranslation("dashboard");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [visitorToken, setVisitorToken] = useState<string | null>(null);
  const [handling, setHandling] = useState<Handling>("ai");
  const [humanIds, setHumanIds] = useState<ReadonlySet<string>>(new Set());
  // The newest message, once the server stored it as an AI answer.
  const [answerId, setAnswerId] = useState<string | null>(null);
  const [csat, setCsat] = useState<Csat | null>(null);
  const [csatClock] = useState(createWriteClock);
  // Overlapping reads (poll, post-turn, escalate): a superseded snapshot
  // must not bring back an older handoff state or transcript.
  const [historyGate] = useState(createLatestGate);
  // Staff replies that arrive by polling are announced once (screen readers).
  const [staffAnnouncement, setStaffAnnouncement] = useState("");
  const seenHumanIds = useRef<{
    convId: string;
    ids: ReadonlySet<string>;
  } | null>(null);
  const [turnSources, setTurnSources] = useState<CitationSource[][]>([]);
  // A reply's choices under the newest reply (tap sends the label): a
  // flow's buttons, or the AI's buttons, list or cards (issue #510).
  const [quickReplies, setQuickReplies] = useState<HostedQuickReplies | null>(
    null,
  );
  // Follow-up replies for the newest AI answer (issue #101).
  const [followUps, setFollowUps] = useState<HostedFollowUps | null>(null);

  const clearSession = useCallback(() => {
    setConversationId(null);
    setVisitorToken(null);
    setHandling("ai");
    setCsat(null);
    setFollowUps(null);
    session.drop();
  }, [session]);

  /** Throws when the read tells nothing; empty when there is no history. */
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
            `/api/widget/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(convId)}/messages${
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
      if (!res.ok) throw new Error("History read failed");
      const freshToken = res.headers.get("X-Visitor-Token");
      if (freshToken && isCurrent()) {
        setVisitorToken(freshToken);
        session.save(convId, freshToken);
      }
      const history = toHostedHistory(await res.json());
      if (!history || !historyGate.isLatest(readId)) {
        throw new Error("History read failed or is out of date");
      }

      setHandling(history.handling);
      setHumanIds(history.humanIds);
      const last = history.messages.at(-1);
      setAnswerId(
        last?.role === "assistant" && !history.humanIds.has(last.id)
          ? last.id
          : null,
      );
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
      return history.messages;
    },
    [agentId, clearSession, csatClock, historyGate, session, t],
  );

  return {
    conversationId,
    setConversationId,
    visitorToken,
    setVisitorToken,
    handling,
    setHandling,
    humanIds,
    answerId,
    csat,
    setCsat,
    csatClock,
    staffAnnouncement,
    turnSources,
    quickReplies,
    followUps,
    clearSession,
    fetchHistory,
  };
}
