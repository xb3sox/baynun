"use client";

import { useCallback, useEffect, useState } from "react";

import { isAgentAllowedInFrame } from "../lib/hosted-chat";
import {
  hostedConversationSchema,
  type HostedAgentPublic as HostedAgent,
} from "../lib/hosted-page";
import { HostedChatSession } from "./hosted-chat-session";
import { HostedChatNotFound, HostedChatSkeleton } from "./hosted-chat-states";

export { HostedChatSkeleton } from "./hosted-chat-states";

export function HostedChatView({
  initialAgent,
  slug,
  workspaceSlug,
  frameAgentId,
  embedded = false,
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
  /**
   * The chat is a part of another page (the demo): it fills its frame, not
   * the window, and leaves the page title to that page.
   */
  embedded?: boolean;
}) {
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
    return <HostedChatSkeleton embedded={embedded} />;
  }

  if (
    (!initialAgent && notFoundState) ||
    !agent ||
    !isAgentAllowedInFrame(frameAgentId, agent.id)
  ) {
    return <HostedChatNotFound embedded={embedded} />;
  }

  return (
    <HostedChatSession
      // Starting over is a new session: nothing of the old one stays on screen.
      key={restart.count}
      agent={agent}
      isRestart={restart.byVisitor}
      isEmbedded={embedded}
      onStartOver={startOver}
    />
  );
}
