"use client";

import { useEffect } from "react";

import { authClient } from "~/lib/auth/client";

import { useChangelogUnread } from "./use-changelog-unread";

interface MarkChangelogReadProps {
  /** ISO date of the newest entry shown on the page. */
  readonly latestAt: string | null;
}

/** Viewing the changelog page marks it read for a signed-in user. */
export const MarkChangelogRead = ({ latestAt }: MarkChangelogReadProps) => {
  const { data } = authClient.useSession();
  const userId = data?.user.id;

  return userId ? <MarkRead userId={userId} latestAt={latestAt} /> : null;
};

const MarkRead = ({
  userId,
  latestAt,
}: {
  readonly userId: string;
  readonly latestAt: string | null;
}) => {
  const { isUnread, markRead } = useChangelogUnread(userId, latestAt);

  useEffect(() => {
    if (!isUnread) return;
    const entry = document.querySelector("main article");
    if (!entry || typeof IntersectionObserver === "undefined") {
      markRead();
      return;
    }
    const observer = new IntersectionObserver(([event]) => {
      if (event?.isIntersecting) {
        observer.disconnect();
        markRead();
      }
    });
    observer.observe(entry);
    return () => observer.disconnect();
  }, [isUnread, markRead]);

  return null;
};
