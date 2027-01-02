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
import { isolate } from "~/modules/common/records/format";
import { useCopyFeedback } from "~/modules/common/records/use-copy-feedback";
import { TurboLink } from "~/modules/common/turbo-link";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { isSiteDomainAllowed } from "../lib/deploy";
import {
  addAgentDomain,
  agentDomainsKey,
  DomainRequestError,
  fetchAgentDomains,
} from "../lib/domains-api";
import { HostText } from "./host-text";
import { wwwTwin } from "./site-host";

import type { DomainErrorKey } from "../lib/domains-api";

/** A later step's own grey is the grey of this page. */
const LATER_ON_GREY = "data-[state=later]:*:first:bg-sidebar-accent";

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
  const code = snippet && (
    <ShowCode snippet={snippet} deployHref={deployHref} />
  );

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
        >
          {code}
        </WebsiteSteps>
      ) : (
        <>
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
          {code}
        </>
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
  children,
}: Pick<WebsiteChannelProps, "orgId" | "agentId" | "snippet"> & {
  readonly domain: string;
  readonly domainLabel: string;
  /** The code itself, for whoever wants to see it. */
  readonly children: React.ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  const permission = usePermission({ agent: ["update"] });
  const resultRef = useRef<HTMLDivElement>(null);
  const twin = wwwTwin(domain);
  const { allow, allowed, isReady, error } = useAllowedDomains({
    orgId,
    agentId,
    domain,
    twin,
    // The pressed button is gone then: focus stays on the result.
    onAllowed: () => resultRef.current?.focus(),
  });
  const isAllowed = allowed.includes(domain);

  // Names only what the list holds, or what the press is about to add.
  const twinLabel = wwwTwin(domainLabel);
  const hasTwin = twin && (!isAllowed || allowed.includes(twin));
  const addresses =
    hasTwin && twinLabel
      ? t("setup.live.addresses", {
          host: isolate(domainLabel),
          twin: isolate(twinLabel),
        })
      : isolate(domainLabel);

  return (
    <StepList>
      <Step
        number={1}
        // Until the list is here, nobody knows if this is done or next.
        state={isAllowed ? "done" : isReady ? "current" : "later"}
        title={t("setup.live.allow")}
        className={LATER_ON_GREY}
        data-testid="allow-site-domain"
      >
        <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
          <div
            ref={resultRef}
            tabIndex={-1}
            role="status"
            className="focus-visible:outline-ring rounded-sm wrap-anywhere outline-none focus-visible:outline-2 focus-visible:outline-solid"
          >
            <HostText>
              {isAllowed ? t("setup.live.worksOn", { addresses }) : addresses}
            </HostText>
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
      </Step>
      <Step
        number={2}
        state={isAllowed ? "current" : "later"}
        title={t("setup.live.addCode")}
        className={LATER_ON_GREY}
      >
        <p className="text-muted-foreground">
          {isAllowed ? t("setup.live.codeHow") : t("setup.live.allowFirst")}
        </p>
        {isAllowed && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <CopyCode code={snippet} />
              <SendCode code={snippet} host={domainLabel} />
            </div>
            {children}
          </>
        )}
      </Step>
    </StepList>
  );
}

function ShowCode({
  snippet,
  deployHref,
}: Pick<WebsiteChannelProps, "snippet" | "deployHref">) {
  const { t } = useTranslation("dashboard");
  return (
    <Disclosure
      label={t("setup.live.showCode")}
      className="w-full"
      contentClassName="flex flex-col items-start gap-2"
    >
      <p className="text-muted-foreground text-sm">
        {t("setup.live.codeWhere")}
      </p>
      <CodeBlock code={snippet} label={t("agents.deploy.snippetCodeLabel")} />
      <TurboLink
        href={deployHref}
        className={cn(buttonVariants({ variant: "link" }), "px-0")}
      >
        {t("setup.live.guides")}
      </TurboLink>
    </Disclosure>
  );
}

function CopyCode({ code }: { readonly code: string }) {
  const { t } = useTranslation(["dashboard", "common"]);
  const { state, copy } = useCopyFeedback();
  const isCopied = state === "copied";
  return (
    <>
      <Button
        variant="outline"
        disabled={!code}
        onClick={() => void copy(code)}
      >
        {isCopied ? (
          <Icons.Check aria-hidden className="text-success" />
        ) : (
          <Icons.Copy aria-hidden />
        )}
        {isCopied ? t("common:copied") : t("setup.live.copyCode")}
      </Button>
      <span role="status" className="sr-only">
        {isCopied && t("common:copied")}
      </span>
      {state === "failed" && (
        <p role="alert" className="text-destructive order-last w-full text-sm">
          {t("records.copyFailed")}
        </p>
      )}
    </>
  );
}

/**
 * For whoever looks after the website: a message with the code, ready to be
 * addressed, in the phone's own share menu or a new email.
 */
function SendCode({
  code,
  host,
}: {
  readonly code: string;
  readonly host: string;
}) {
  const { t } = useTranslation("dashboard");
  if (!code) return null;
  const title = t("setup.live.sendSubject", { host });
  const text = t("setup.live.sendBody", { host, code });
  return (
    <a
      href={`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`}
      className={buttonVariants({ variant: "outline" })}
      onClick={(event) => {
        if (!("share" in navigator)) return;
        event.preventDefault();
        // Closing the menu without a choice is not a fault.
        navigator.share({ title, text }).catch(() => undefined);
      }}
    >
      <Icons.Send aria-hidden className="rtl:-scale-x-100" />
      {t("setup.live.sendCode")}
    </a>
  );
}

/**
 * One press adds the website to the agent's allowed addresses, with the same
 * request and checks as the Deploy page. Visitors arrive with and without
 * `www.`, and each is an address of its own.
 */
function useAllowedDomains({
  orgId,
  agentId,
  domain,
  twin,
  onAllowed,
}: {
  readonly orgId: string;
  readonly agentId: string;
  readonly domain: string;
  readonly twin: string | null;
  readonly onAllowed: () => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<DomainErrorKey | null>(null);
  // Saved by this page: shown as allowed until a newer list says otherwise.
  const [saved, setSaved] = useState<
    readonly { readonly domain: string; readonly at: number }[]
  >([]);
  const queryKey = agentDomainsKey(orgId, agentId);
  const query = useQuery({
    queryKey,
    queryFn: () => fetchAgentDomains(orgId, agentId),
  });

  const add = async (address: string) => {
    try {
      await addAgentDomain(orgId, agentId, address);
    } catch (reason) {
      // Already in the list (another tab, a teammate): that is the goal.
      const isThere =
        reason instanceof DomainRequestError && reason.key === "domainExists";
      if (!isThere) throw reason;
    }
    return address;
  };

  const allow = useMutation({
    mutationFn: async () => {
      const added = [await add(domain)];
      // The website itself went in. A second address that does not is left out
      // of the sentence, and the Deploy page still takes it.
      if (twin) {
        await add(twin).then(
          () => added.push(twin),
          () => undefined,
        );
      }
      return added;
    },
    onSuccess: async (added) => {
      setError(null);
      const at = Date.now();
      setSaved(added.map((address) => ({ domain: address, at })));
      await queryClient.invalidateQueries({ queryKey });
      onAllowed();
    },
    onError: (reason: Error) => {
      setError(
        reason instanceof DomainRequestError ? reason.key : "domainError",
      );
    },
  });

  const list = query.data?.domains.map((entry) => entry.domain);
  return {
    allow,
    error,
    isReady: !query.isPending,
    allowed: [domain, twin].filter(
      (address): address is string =>
        address !== null &&
        isSiteDomainAllowed({
          domain: address,
          saved: saved.find((entry) => entry.domain === address) ?? null,
          allowed: list,
          allowedAt: query.dataUpdatedAt,
        }),
    ),
  };
}
