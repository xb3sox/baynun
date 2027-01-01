"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { openInquiriesQuery } from "../lib/inquiries";
import { isolate } from "../lib/knowledge";
import { summarize } from "../lib/upload-queue";

import type { useKnowledgeUploads } from "../hooks/use-knowledge-uploads";
import type { useWebsiteReader } from "../hooks/use-website-reader";

type Reader = ReturnType<typeof useWebsiteReader>;
type Uploads = ReturnType<typeof useKnowledgeUploads>;

export const isReading = ({ crawl }: Reader) =>
  crawl.status === "queued" || crawl.status === "reading";

/**
 * At most three quiet lines above the list: what hurts the answers, what is
 * still on its way here, and what did not arrive. Each says it once: a source
 * that is in the list already shows its own state there. On a phone the
 * questions without an answer are one more.
 */
export function KnowledgeNotices({
  attentionCount,
  failedCount,
  onShowAttention,
  readingUrl,
  uploads,
  onReviewUploads,
  children,
}: {
  /** Sources to look after, by status; 0 when the list says it by itself. */
  attentionCount: number;
  failedCount: number;
  onShowAttention: () => void;
  /** A website that is being read and is not in the list yet. */
  readingUrl: string | null;
  uploads: Uploads;
  onReviewUploads: () => void;
  /** `UnansweredLine`. */
  children?: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const sending = uploads.items.filter(
    ({ stage }) => stage === "queued" || stage === "uploading",
  ).length;
  // A file that reached the server has its own row in the list, with the reason.
  const failed = uploads.items.filter(
    ({ stage, sourceId }) => stage === "failed" && !sourceId,
  ).length;

  return (
    // Lines of 44 px on a phone hold their own space, so they give back some.
    <div
      className={cn(
        "flex flex-col max-md:-my-2.5",
        // Nothing in it: no space for it either.
        "max-md:has-[>[role=status]:empty:last-child]:mt-0 max-md:has-[>[role=status]:empty:last-child]:-mb-4 md:has-[>[role=status]:empty]:-mb-4",
      )}
    >
      {/* Always there, so what appears in it is read out, politely. */}
      <div role="status" className="flex flex-col md:gap-2">
        {attentionCount + failedCount > 0 ? (
          <NoticeLine
            icon={
              <Icons.TriangleAlert
                className={
                  attentionCount > 0 ? "text-warning" : "text-destructive"
                }
              />
            }
            action={t("agents.sources.health.show")}
            onAction={onShowAttention}
          >
            {failedCount === 0
              ? t("agents.sources.health.title", { count: attentionCount })
              : attentionCount === 0
                ? t("agents.sources.health.failed", { count: failedCount })
                : t("agents.sources.health.mixed", {
                    count: attentionCount,
                    failed: failedCount,
                  })}
          </NoticeLine>
        ) : null}
        {readingUrl ? (
          <NoticeLine icon={<Spinner className="text-primary" />}>
            {t("agents.sources.website.reading", {
              host: isolate(new URL(readingUrl).hostname),
            })}
          </NoticeLine>
        ) : null}
        {sending > 0 ? (
          <NoticeLine icon={<Spinner className="text-primary" />}>
            {t("agents.sources.files.working", { count: sending })}
          </NoticeLine>
        ) : null}
        {failed > 0 ? (
          <NoticeLine
            icon={<Icons.TriangleAlert className="text-destructive" />}
            action={t("agents.sources.files.review")}
            onAction={onReviewUploads}
          >
            {t("agents.sources.files.someFailed", { count: failed })}
          </NoticeLine>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function NoticeLine({
  icon,
  action,
  onAction,
  children,
}: {
  icon: React.ReactNode;
  action?: string;
  onAction?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-6 flex-wrap items-center gap-x-3 text-sm max-md:min-h-11 md:gap-y-1">
      <span className="flex min-w-0 items-start gap-2 wrap-anywhere">
        <span
          aria-hidden
          className="flex h-5 shrink-0 items-center [&_svg]:size-4"
        >
          {icon}
        </span>
        {children}
      </span>
      {action ? (
        <Button
          variant="link"
          className="h-auto min-h-6 p-0 max-md:min-h-11"
          onClick={onAction}
        >
          {action}
        </Button>
      ) : null}
    </div>
  );
}

/** The API lists at most this many open questions. */
const INQUIRIES_LIMIT = 100;

/**
 * Phones only: the questions that wait for an answer, one tap away. Wider,
 * their tab with the same number is right above.
 */
export function UnansweredLine({
  orgId,
  agentId,
  href,
}: {
  orgId: string;
  agentId: string;
  href: string;
}) {
  const { t } = useTranslation("dashboard");
  const open =
    useQuery(openInquiriesQuery(orgId, agentId)).data?.inquiries.length ?? 0;
  if (open === 0) return null;

  return (
    <Link
      href={href}
      className="focus-visible:outline-ring flex min-h-11 items-center gap-2 self-start rounded-md text-sm outline-none focus-visible:outline-2 focus-visible:outline-solid md:hidden"
    >
      <Icons.MessageCircleQuestion
        aria-hidden
        className="text-muted-foreground size-4 shrink-0"
      />
      <span className="min-w-0">{t("agents.unanswered.title")}</span>
      <bdi dir="ltr" className="text-muted-foreground tabular-nums">
        {open >= INQUIRIES_LIMIT ? `${INQUIRIES_LIMIT}+` : open}
      </bdi>
      <Icons.ChevronRight
        aria-hidden
        className="text-muted-foreground size-4 shrink-0 rtl:-scale-x-100"
      />
    </Link>
  );
}

/**
 * What ends while the sheet is closed would otherwise be silent: a website
 * that was read, files that were added. Both offer the test chat.
 */
export function useFinishedToasts({
  isAdding,
  reader,
  uploads,
  onTest,
}: {
  /** The sheet is open: it says it itself. */
  isAdding: boolean;
  reader: Reader;
  uploads: Uploads;
  onTest: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const { ready, active } = summarize(uploads.items);
  const crawlStatus = reader.crawl.status;
  const before = useRef({ crawlStatus, active, ready });
  /** Files that were ready when this run began, or when the sheet closed. */
  const said = useRef(ready);

  useEffect(() => {
    const previous = before.current;
    before.current = { crawlStatus, active, ready };
    if (isAdding || active === 0) {
      const added = ready - said.current;
      said.current = ready;
      if (!isAdding && previous.active > 0 && added > 0) {
        toast.add({
          title: t("agents.sources.files.toastDone", { count: added }),
          type: "success",
          actionProps: { children: t("agents.dock.testIt"), onClick: onTest },
        });
      }
    }
    if (isAdding || previous.crawlStatus === crawlStatus) return;
    if (crawlStatus === "done") {
      toast.add({
        title: t("agents.sources.website.toastDone"),
        type: "success",
        actionProps: { children: t("agents.dock.testIt"), onClick: onTest },
      });
    } else if (crawlStatus === "failed") {
      toast.add({
        title: t("agents.sources.website.toastFailed"),
        type: "error",
      });
    }
  }, [active, crawlStatus, isAdding, onTest, ready, t]);
}
