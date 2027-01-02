"use client";

import { useMutation } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";

import { useCopyFeedback } from "~/modules/common/records/use-copy-feedback";
import { TurboLink } from "~/modules/common/turbo-link";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { CopyButton } from "../components/copy-button";
import { WhatsAppHint } from "../components/whatsapp-hint";
import { useApiErrorText } from "../hooks/use-api-error-text";
import { ApiError, toApiError } from "../lib/api-error";
import {
  buildEmbedSnippet,
  buildHostedChatUrl,
  siteDomain,
} from "../lib/deploy";
import { isUpToDate, namedInstructions } from "../lib/flow-agent";
import { BackButton } from "./back-button";
import { LoadProblem } from "./load-problem";
import { siteHost } from "./site-host";
import { StepActions } from "./step-actions";
import { StepHeading } from "./step-heading";
import { FACT_LINK } from "./use-status-facts";
import { WebsiteChannel } from "./website-channel";

import type { FlowAgent } from "../lib/flow-agent";
import type { FlowAgentQuery } from "./use-flow-agent";

interface LiveStepProps {
  readonly headingRef: React.RefObject<HTMLHeadingElement | null>;
  readonly orgId: string;
  readonly workspaceSlug: string;
  readonly businessName: string;
  readonly site: string | null;
  readonly agentQuery: FlowAgentQuery;
  /** No source is ready, and none is being read. */
  readonly hasNothingToAnswer: boolean;
  readonly homeHref: string;
  readonly deployHref: string;
  readonly channelsHref: string;
  readonly onAddKnowledge: () => void;
  readonly onPublished: () => Promise<void>;
  readonly onBack: () => void;
}

/** Publish, then the ways customers can reach the agent. */
export function LiveStep(props: LiveStepProps) {
  const { headingRef, agentQuery, businessName, homeHref, onBack } = props;
  const { t } = useTranslation("dashboard");
  const permission = usePermission({ agent: ["publish"] });
  const agent = agentQuery.data;
  const isPublished = !!agent?.agent.currentReleaseId;
  // An admin sends the page to the owner; once it is live there is no need.
  const needsOwner = !permission.allowed && !isPublished;
  const publish = usePublish(props);

  // Until then "Publish your agent" would be wrong for a live one.
  const isKnown = !agentQuery.isPending && !permission.isLoading;

  return (
    <section
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-6"
    >
      <StepHeading
        ref={headingRef}
        className={isKnown ? undefined : "sr-only"}
        title={
          !isKnown
            ? t("agents.create.steps.live")
            : isPublished
              ? t("setup.live.done")
              : t("agents.create.live.title")
        }
        description={
          !isKnown
            ? undefined
            : isPublished
              ? t("setup.live.where")
              : t("agents.create.live.description")
        }
      />

      {!isKnown ? (
        <div aria-hidden className="flex flex-col gap-6">
          <div className="flex flex-col gap-2.5">
            <Skeleton className="h-7 w-60" />
            <Skeleton className="h-4 w-80 max-w-full" />
          </div>
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-9 w-28 max-md:h-11" />
        </div>
      ) : !agent ? (
        <LoadProblem
          error={agentQuery.error}
          onRetry={() => agentQuery.refetch()}
        />
      ) : (
        <>
          {isPublished ? (
            <Channels {...props} agent={agent} />
          ) : (
            <WhatGoesLive agent={agent} businessName={businessName} />
          )}
          {!isPublished && props.hasNothingToAnswer && (
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 text-sm">
              <p>{t("setup.try.nothing")}</p>
              <Button
                variant="link"
                className={FACT_LINK}
                onClick={props.onAddKnowledge}
              >
                {t("setup.try.add")}
              </Button>
            </div>
          )}
          <PublishProblem error={publish.error} />
          {needsOwner && <p className="text-sm">{t("agents.review.owner")}</p>}
          <StepActions>
            {(isPublished || needsOwner) && (
              <TurboLink
                href={homeHref}
                // Once it is live, the link to send customers comes first.
                className={buttonVariants({
                  variant: isPublished ? "outline" : "default",
                })}
              >
                {t("setup.live.home")}
              </TurboLink>
            )}
            {permission.allowed && !isUpToDate(agent) && (
              <Button
                variant={isPublished ? "outline" : "default"}
                disabled={
                  publish.isPending ||
                  !agent.latestVersion ||
                  agentQuery.isFetching ||
                  agentQuery.isError
                }
                onClick={() => publish.mutate(agent)}
              >
                {publish.isPending && <Spinner aria-hidden />}
                {publish.isPending
                  ? t("agents.publishing")
                  : isPublished
                    ? t("agents.create.live.publishAgain")
                    : t("agents.create.live.publish")}
              </Button>
            )}
            {needsOwner && <CopyPageLink />}
            <BackButton onClick={onBack} />
          </StepActions>
        </>
      )}
    </section>
  );
}

/** Publishes exactly the version on screen; a newer one is loaded instead. */
function usePublish({
  orgId,
  agentQuery,
  headingRef,
  onPublished,
}: LiveStepProps) {
  return useMutation({
    mutationFn: async ({ agent, latestVersion }: FlowAgent) => {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agent.id}/releases`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedVersionId: latestVersion?.id,
            expectedReleaseId: agent.currentReleaseId,
          }),
        },
      );
      if (!res.ok) throw await toApiError(res);
    },
    onSuccess: async () => {
      await onPublished();
      // "Your agent is live" is the answer to the press.
      headingRef.current?.focus();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void agentQuery.refetch();
      }
    },
  });
}

function PublishProblem({ error }: { readonly error: unknown }) {
  const errorText = useApiErrorText();
  if (!error) return null;
  return (
    <Alert variant="destructive">
      <Icons.TriangleAlert />
      <AlertDescription>{errorText(error)}</AlertDescription>
    </Alert>
  );
}

function WhatGoesLive({
  agent,
  businessName,
}: Pick<LiveStepProps, "businessName"> & { readonly agent: FlowAgent }) {
  const { t } = useTranslation("dashboard");
  const version = agent.latestVersion;
  if (!version) return null;
  return (
    <Disclosure
      label={t("setup.live.what")}
      // Nobody asks which version the first one is.
      summary={
        version.versionNumber > 1 &&
        t("agents.review.version", { number: version.versionNumber })
      }
      className="border-y"
      contentClassName="flex flex-col gap-1.5 text-sm"
    >
      <h2 className="font-medium">{t("agents.review.instructions")}</h2>
      <p
        dir="auto"
        className="text-muted-foreground wrap-anywhere whitespace-pre-wrap"
      >
        {namedInstructions(version.systemPrompt, businessName)}
      </p>
    </Disclosure>
  );
}

function Channels({
  orgId,
  workspaceSlug,
  site,
  agent: { agent },
  deployHref,
  channelsHref,
}: LiveStepProps & { readonly agent: FlowAgent }) {
  const { t, i18n } = useTranslation("dashboard");
  const origin = useOrigin();
  const chatUrl = origin
    ? buildHostedChatUrl(origin, i18n.language, workspaceSlug, agent.slug)
    : "";

  return (
    <div className="flex flex-col divide-y border-y">
      <div className="flex flex-col gap-2 py-4">
        <h2 className="text-sm font-semibold">{t("setup.live.link")}</h2>
        {chatUrl ? (
          <ChatLink url={chatUrl} />
        ) : (
          <Skeleton className="h-16 w-full" />
        )}
      </div>
      <WebsiteChannel
        orgId={orgId}
        agentId={agent.id}
        domain={siteDomain(site)}
        domainLabel={site ? siteHost(site) : null}
        snippet={origin ? buildEmbedSnippet(origin, agent.id) : ""}
        deployHref={deployHref}
      />
      <WhatsAppHint channelsHref={channelsHref} />
    </div>
  );
}

/** The first thing to do with a live agent: its link, and a filled Copy. */
function ChatLink({ url }: { readonly url: string }) {
  const { t } = useTranslation(["dashboard", "common"]);
  return (
    <>
      <p className="text-muted-foreground text-sm">
        {t("setup.live.linkNote")}
      </p>
      <bdi
        dir="ltr"
        title={url}
        className="bg-muted/60 truncate rounded-lg border px-3 py-2 text-start font-mono text-xs"
      >
        {url}
      </bdi>
      <div className="flex items-start gap-2">
        <CopyButton
          text={url}
          label={t("agents.deploy.copyLink")}
          variant="default"
          size="default"
        />
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("common:ui.openLink", { label: t("setup.live.link") })}
          className={buttonVariants({ variant: "outline" })}
        >
          <Icons.ArrowUpRight aria-hidden className="rtl:-scale-x-100" />
          {t("common:open")}
        </a>
      </div>
    </>
  );
}

/** For an admin to send to the owner, who can publish from the same page. */
function CopyPageLink() {
  const { t } = useTranslation(["common", "dashboard"]);
  const { state, copy } = useCopyFeedback();
  return (
    <>
      <Button variant="outline" onClick={() => void copy(window.location.href)}>
        {state === "copied" ? (
          <Icons.Check aria-hidden className="text-success" />
        ) : (
          <Icons.Copy aria-hidden />
        )}
        {state === "copied"
          ? t("common:copied")
          : t("dashboard:setup.live.copyPage")}
      </Button>
      <span role="status" className="sr-only">
        {state === "copied" && t("common:copied")}
      </span>
      {state === "failed" && (
        <p role="alert" className="text-destructive text-sm">
          {t("dashboard:records.copyFailed")}
        </p>
      )}
    </>
  );
}

const subscribeNothing = () => () => undefined;

/** Known only in the browser; the server renders a placeholder. */
const useOrigin = () =>
  useSyncExternalStore(
    subscribeNothing,
    () => window.location.origin,
    () => "",
  );
