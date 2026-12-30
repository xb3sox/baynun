"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button, buttonVariants } from "@workspace/ui-web/button";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { Step, StepList } from "@workspace/ui-web/step-list";

import { CodeBlock } from "~/modules/common/records/code-block";
import { TurboLink } from "~/modules/common/turbo-link";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { CopyButton } from "../components/copy-button";
import { isSiteDomainAllowed } from "../lib/deploy";
import {
  addAgentDomain,
  agentDomainsKey,
  DomainRequestError,
  fetchAgentDomains,
} from "../lib/domains-api";

import type { DomainErrorKey } from "../lib/domains-api";

interface WebsiteChannelProps {
  readonly orgId: string;
  readonly agentId: string;
  /** The website's host as the browser sends it, if there is a website. */
  readonly domain: string | null;
  /** The same host as its owner writes it. */
  readonly domainLabel: string | null;
  readonly snippet: string;
  readonly deployHref: string;
}

/** The chat on their website: the address first, then the code. */
export function WebsiteChannel({
  orgId,
  agentId,
  domain,
  domainLabel,
  snippet,
  deployHref,
}: WebsiteChannelProps) {
  const { t } = useTranslation("dashboard");

  return (
    <div className="flex flex-col gap-1 py-4">
      <h2 className="text-sm font-semibold">{t("setup.live.website")}</h2>
      {domain ? (
        <WebsiteSteps
          orgId={orgId}
          agentId={agentId}
          domain={domain}
          domainLabel={domainLabel ?? domain}
          snippet={snippet}
          deployHref={deployHref}
        />
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted-foreground text-sm">
            {t("setup.live.noSite")}
          </p>
          <TurboLink
            href={deployHref}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("setup.live.addAddress")}
          </TurboLink>
        </div>
      )}
      {snippet && (
        <Disclosure label={t("setup.live.showCode")}>
          <CodeBlock
            code={snippet}
            label={t("agents.deploy.snippetCodeLabel")}
          />
          <TurboLink
            href={deployHref}
            className={cn(buttonVariants({ variant: "link" }), "mt-2 px-0")}
          >
            {t("setup.live.guides")}
          </TurboLink>
        </Disclosure>
      )}
    </div>
  );
}

function WebsiteSteps({
  orgId,
  agentId,
  domain,
  domainLabel,
  snippet,
  deployHref,
}: Omit<WebsiteChannelProps, "domain" | "domainLabel"> & {
  readonly domain: string;
  readonly domainLabel: string;
}) {
  const { t } = useTranslation("dashboard");
  const permission = usePermission({ agent: ["update"] });
  const resultRef = useRef<HTMLDivElement>(null);
  const { allow, isAllowed, isReady, error } = useAllowedDomain({
    orgId,
    agentId,
    domain,
    // The pressed button is gone then: focus stays on the result.
    onAllowed: () => resultRef.current?.focus(),
  });

  return (
    <StepList>
      <Step
        number={1}
        state={isAllowed ? "done" : "current"}
        title={t("setup.live.allow")}
        data-testid="allow-site-domain"
      >
        <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
          <bdi dir="ltr" className="wrap-anywhere">
            {domainLabel}
          </bdi>
          <div
            ref={resultRef}
            tabIndex={-1}
            role="status"
            className="focus-visible:outline-ring rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-solid"
          >
            {isAllowed && (
              <span className="text-success flex items-center gap-1 font-medium">
                <Icons.CircleCheck className="size-4" aria-hidden />
                {t("agents.create.live.domainAllowed")}
              </span>
            )}
          </div>
          {!isAllowed && permission.allowed && (
            <Button
              variant="outline"
              disabled={allow.isPending || !isReady}
              onClick={() => allow.mutate()}
            >
              {allow.isPending && <Spinner aria-hidden />}
              {allow.isPending
                ? t("agents.create.live.allowingDomain")
                : t("agents.create.live.domainsAction")}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-destructive">
            {t(`agents.deploy.${error}`)}
          </p>
        )}
        {!isAllowed && !permission.allowed && !permission.isLoading && (
          <p>{t("agents.deploy.domainsReadOnly")}</p>
        )}
        <p className="text-muted-foreground">
          {t("agents.create.live.domainsExactHint")}{" "}
          <TurboLink
            href={deployHref}
            className="text-primary underline underline-offset-4"
          >
            {t("agents.create.live.domainsManage")}
          </TurboLink>
        </p>
      </Step>
      <Step
        number={2}
        state={isAllowed ? "current" : "later"}
        title={t("setup.live.copyCode")}
      >
        <p className="text-muted-foreground">
          {isAllowed
            ? t("agents.create.live.snippetBody")
            : t("setup.live.allowFirst")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton text={snippet} label={t("agents.deploy.copySnippet")} />
        </div>
      </Step>
    </StepList>
  );
}

/**
 * One press adds the website to the agent's allowed addresses, with the same
 * request and checks as the Deploy page.
 */
function useAllowedDomain({
  orgId,
  agentId,
  domain,
  onAllowed,
}: {
  readonly orgId: string;
  readonly agentId: string;
  readonly domain: string;
  readonly onAllowed: () => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<DomainErrorKey | null>(null);
  // Saved by this page: shown as allowed until a newer list says otherwise.
  const [saved, setSaved] = useState<{ domain: string; at: number } | null>(
    null,
  );
  const queryKey = agentDomainsKey(orgId, agentId);
  const query = useQuery({
    queryKey,
    queryFn: () => fetchAgentDomains(orgId, agentId),
  });

  const allow = useMutation({
    mutationFn: async () => {
      try {
        await addAgentDomain(orgId, agentId, domain);
      } catch (reason) {
        // Already in the list (another tab, a teammate): that is the goal.
        const isThere =
          reason instanceof DomainRequestError && reason.key === "domainExists";
        if (!isThere) throw reason;
      }
    },
    onSuccess: async () => {
      setError(null);
      setSaved({ domain, at: Date.now() });
      await queryClient.invalidateQueries({ queryKey });
      onAllowed();
    },
    onError: (reason: Error) => {
      setError(
        reason instanceof DomainRequestError ? reason.key : "domainError",
      );
    },
  });

  return {
    allow,
    error,
    isReady: !query.isPending,
    isAllowed: isSiteDomainAllowed({
      domain,
      saved,
      allowed: query.data?.domains.map((entry) => entry.domain),
      allowedAt: query.dataUpdatedAt,
    }),
  };
}
