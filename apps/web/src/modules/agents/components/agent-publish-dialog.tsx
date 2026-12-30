"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { localizeHref, useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import { Icons } from "@workspace/ui-web/icons";
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import { formatClock, formatDayLabel } from "~/modules/inbox/lib/format";
import { useActiveOrganization } from "~/modules/organization/hooks/use-active-organization";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { agents } from "../lib/api";
import { ApiError, toApiError } from "../lib/api-error";
import { PublishChanges } from "./agent-publish-dialog-changes";

import type { AgentDetail } from "../lib/api";

/** What the review showed: the server refuses to publish anything newer. */
interface ReviewedVersion {
  readonly expectedVersionId: string;
  readonly expectedReleaseId: string | null;
}

/**
 * What is live, what would replace it, and the button that does it. With
 * nothing new to publish it only shows the live version.
 */
export function AgentPublishDialog({
  agentId,
  isOpen,
  onOpenChange,
}: {
  agentId: string;
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const router = useRouter();
  const queryClient = useQueryClient();
  const { activeOrganization } = useActiveOrganization();
  const orgId = activeOrganization?.id ?? "";
  const routes = pathsConfig.dashboard.organization(
    activeOrganization?.slug ?? "",
  ).agents;

  // Every opening is a new review: reopened while it still fades out, the
  // window would otherwise keep the versions of the last one.
  const [opening, setOpening] = useState({ isOpen, count: 0 });
  if (opening.isOpen !== isOpen) {
    setOpening({ isOpen, count: opening.count + (isOpen ? 1 : 0) });
  }

  const publish = useMutation({
    mutationFn: async (reviewed: ReviewedVersion) => {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agentId}/releases`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            changelog: "Published from dashboard",
            ...reviewed,
          }),
        },
      );
      // A refusal (e.g. the simulated-customer gate, #511) is shown translated.
      if (!res.ok) throw await toApiError(res);
      return res.json();
    },
    onSuccess: async (_release, { expectedReleaseId }) => {
      onOpenChange(false);
      // The first time there is no channel yet, so nothing to try there.
      const isFirst = expectedReleaseId === null;
      toast.add({
        title: t("agents.releasePublished"),
        description: isFirst
          ? undefined
          : t("agents.publishDialog.tryChannels"),
        type: "success",
        actionProps: {
          children: isFirst
            ? t("agents.publishDialog.channels")
            : t("agents.publishDialog.openChannels"),
          onClick: () =>
            router.push(localizeHref(routes.deploy(agentId), i18n.language)),
        },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
        queryClient.invalidateQueries({ queryKey: ["agents", orgId] }),
      ]);
    },
    onError: () =>
      queryClient.invalidateQueries({ queryKey: ["agent", orgId, agentId] }),
  });

  const setOpen = (open: boolean) => {
    if (publish.isPending) return;
    publish.reset();
    onOpenChange(open);
  };

  return (
    <Modal
      open={isOpen}
      dialog={{ onOpenChange: setOpen }}
      drawer={{ onOpenChange: setOpen }}
    >
      <ModalContent className="max-h-[90dvh] wrap-anywhere md:max-w-120">
        <PublishReview
          key={opening.count}
          orgId={orgId}
          agentId={agentId}
          testsHref={routes.evals(agentId)}
          isPublishing={publish.isPending}
          publishError={publish.error}
          onPublish={publish.mutate}
          onCancel={() => setOpen(false)}
        />
      </ModalContent>
    </Modal>
  );
}

function PublishReview({
  orgId,
  agentId,
  testsHref,
  isPublishing,
  publishError,
  onPublish,
  onCancel,
}: {
  orgId: string;
  agentId: string;
  testsHref: string;
  isPublishing: boolean;
  publishError: Error | null;
  onPublish: (reviewed: ReviewedVersion) => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation(["dashboard", "common"]);
  const errorText = useApiErrorText();
  const { data, error, isError, isFetching, refetch } = useQuery(
    agents.queries.detail(orgId, agentId),
  );
  // Fixed while it is read. Opens on what is cached, then shows what the
  // refetch finds; Publish stays disabled until it lands.
  const [review, setReview] = useState<AgentDetail | undefined>(data);
  useEffect(() => {
    let isCancelled = false;
    const load = async () => {
      const result = await refetch();
      if (result.data && !isCancelled) setReview(result.data);
    };
    void load();
    return () => {
      isCancelled = true;
    };
  }, [refetch]);

  const draft = review?.latestVersion;
  const live = review?.publishedVersionNumber ?? null;
  const release = review?.releases.find(
    (item) => item.id === review.agent.currentReleaseId,
  );
  const hasChanges = !!draft && draft.versionNumber !== live;
  // Publishing an agent again also turns one that is off back on.
  const canPublish = hasChanges || review?.agent.status !== "active";
  const isStale =
    !!review &&
    (draft?.id !== data?.latestVersion?.id ||
      review.agent.currentReleaseId !== data?.agent.currentReleaseId);
  const failure = publishError ?? (isError ? error : null);

  /** A version and, in grey, when it was made. */
  const version = (number: number, madeAt?: string) => (
    <span className="flex flex-wrap justify-between gap-x-4">
      {t("agents.review.version", { number })}
      {madeAt && (
        <span className="text-muted-foreground font-normal whitespace-nowrap first-letter:uppercase">
          {t("agents.review.at", {
            day: formatDayLabel(madeAt, i18n.language),
            time: formatClock(madeAt, i18n.language),
          })}
        </span>
      )}
    </span>
  );

  const changes = live === null ? [] : (review?.changedFields ?? []);

  return (
    <>
      <ModalHeader className="max-md:items-start max-md:pb-3 max-md:text-start">
        <ModalTitle>
          {hasChanges
            ? t("agents.review.title")
            : t("agents.shell.liveDetails")}
        </ModalTitle>
        <ModalDescription>
          <bdi dir="auto">{review?.agent.name}</bdi>
        </ModalDescription>
      </ModalHeader>

      <ModalBody className="flex min-h-0 flex-col gap-4 text-sm *:shrink-0 max-md:overflow-y-auto">
        <p>
          {live === null
            ? t("agents.review.first")
            : changes.length
              ? t("agents.review.result")
              : t("agents.review.same")}
        </p>

        <div className="divide-y border-y">
          <DetailList className="py-1.5">
            <DetailRow label={t("agents.review.live")}>
              {live === null
                ? t("agents.review.none")
                : version(live, release?.publishedAt)}
            </DetailRow>
            {hasChanges && (
              <DetailRow
                label={t("agents.review.draft")}
                className="font-medium"
              >
                {version(draft.versionNumber, draft.createdAt)}
              </DetailRow>
            )}
          </DetailList>

          {draft && (
            <PublishChanges
              orgId={orgId}
              agentId={agentId}
              version={draft}
              liveModel={review.activeModelName}
              // With nothing to compare, what the agent was told.
              fields={changes.length ? changes : ["systemPrompt"]}
              since={changes.length && live !== null ? live : undefined}
            />
          )}
        </div>

        {(isStale || failure) && (
          <Alert variant="destructive">
            <Icons.TriangleAlert aria-hidden />
            <AlertDescription>
              <p dir="auto">
                {isStale ? t("agents.review.changed") : errorText(failure)}
              </p>
              {!isStale &&
                failure instanceof ApiError &&
                failure.code === "agent.eval_gate_failed" && (
                  <TurboLink
                    href={testsHref}
                    onClick={onCancel}
                    className="font-medium underline underline-offset-4"
                  >
                    {t("agents.publishDialog.testResults")}
                  </TurboLink>
                )}
            </AlertDescription>
          </Alert>
        )}
      </ModalBody>

      <ModalFooter className="max-md:flex-col-reverse md:pt-2">
        <Button variant="outline" disabled={isPublishing} onClick={onCancel}>
          {canPublish ? t("agents.review.cancel") : t("common:close")}
        </Button>
        {canPublish && (
          <Button
            disabled={
              !draft || isPublishing || isStale || isFetching || isError
            }
            onClick={() => {
              if (!draft || !review) return;
              onPublish({
                expectedVersionId: draft.id,
                expectedReleaseId: review.agent.currentReleaseId,
              });
            }}
          >
            {isPublishing && <Spinner aria-hidden />}
            {isPublishing
              ? t("agents.publishing")
              : hasChanges
                ? t("agents.review.publishVersion", {
                    number: draft.versionNumber,
                  })
                : t("agents.publish")}
          </Button>
        )}
      </ModalFooter>
    </>
  );
}
