import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button, buttonVariants } from "@workspace/ui-web/button";

import { isolate } from "~/modules/common/records/format";
import { TurboLink } from "~/modules/common/turbo-link";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { summarizeKnowledge } from "../lib/knowledge";
import { siteHost } from "./site-host";
import { findSiteSource } from "./site-reading";

import type { SiteReading } from "./site-reading";
import type { useSiteReading } from "./use-site-reading";
import type { StatusRowState } from "@workspace/ui-web/status-row";
import type { ReactNode } from "react";

/** In line with the sentence above it. */
export const FACT_LINK = "h-7 px-0 max-md:min-h-11 pointer-coarse:min-h-11";

/** One true sentence about the agent, and what can be done about it. */
export interface StatusFact {
  readonly id: "site" | "sources" | "nothing";
  readonly state: StatusRowState;
  readonly title: string;
  readonly description?: string;
  readonly actions?: ReactNode;
  /** The one of them that phones show beside the chat, when it is needed. */
  readonly next?: ReactNode;
  /** One of them already leads to writing something. */
  readonly offersText?: boolean;
}

export interface StatusActions {
  readonly knowledgeHref: string;
  readonly onRead: (site: string) => void;
  readonly onAdd: () => void;
  readonly onChangeAddress: () => void;
}

/** What the agent can answer from right now, most important first. */
export function useStatusFacts(
  site: string | null,
  known: ReturnType<typeof useSiteReading>,
  actions: StatusActions,
): StatusFact[] {
  const { t, i18n } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const { sources, reading } = known;
  const number = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });
  const counted = (count: number) => ({
    count,
    formatted: number.format(count),
  });
  const check = () => void sources.refetch();
  const seeSources = (
    <TurboLink
      href={actions.knowledgeHref}
      className={cn(buttonVariants({ variant: "link" }), FACT_LINK)}
    >
      {t("agents.create.website.manageSources")}
    </TurboLink>
  );

  const checkAgain = (
    <Button variant="link" className={FACT_LINK} onClick={check}>
      {t("agents.create.website.checkAgain")}
    </Button>
  );
  const addText = (label: string) => (
    <Button variant="link" className={FACT_LINK} onClick={actions.onAdd}>
      {label}
    </Button>
  );

  const facts: StatusFact[] = [];
  if (site && reading) {
    facts.push({ id: "site", ...siteFact(site, reading) });
  }

  if (!sources.data) {
    // With a website its own line already says that the check failed.
    if (sources.isError && !site) {
      facts.push({
        id: "sources",
        state: "failed",
        title: t("agents.create.knowledge.summary.loadError"),
        description: errorText(sources.error),
        actions: (
          <Button variant="link" className={FACT_LINK} onClick={check}>
            {t("agents.create.knowledge.summary.retry")}
          </Button>
        ),
      });
    }
    return facts;
  }

  const siteSource = site ? findSiteSource(sources.data, site) : undefined;
  const others = summarizeKnowledge(
    sources.data.filter((source) => source !== siteSource),
  );
  if (others.ready + others.processing + others.failed > 0) {
    const notes = [
      others.processing > 0 &&
        others.ready > 0 &&
        t(
          "agents.create.knowledge.summary.processing",
          counted(others.processing),
        ),
      others.failed > 0 &&
        others.ready + others.processing > 0 &&
        t("agents.create.knowledge.summary.failed", counted(others.failed)),
    ].filter((note) => note !== false);
    facts.push({
      id: "sources",
      state:
        others.processing > 0 ? "busy" : others.ready > 0 ? "done" : "failed",
      title:
        others.ready > 0
          ? t("agents.create.knowledge.summary.ready", counted(others.ready))
          : others.processing > 0
            ? t(
                "agents.create.knowledge.summary.processing",
                counted(others.processing),
              )
            : t(
                "agents.create.knowledge.summary.failed",
                counted(others.failed),
              ),
      description: notes.join(" · ") || undefined,
      actions: seeSources,
    });
  } else if (!site) {
    facts.push({
      id: "nothing",
      state: "idle",
      title: t("setup.try.nothing"),
      actions: addText(t("setup.try.add")),
      next: addText(t("setup.try.add")),
      offersText: true,
    });
  }
  return facts;

  function siteFact(url: string, state: SiteReading): Omit<StatusFact, "id"> {
    // Isolated: a Latin address keeps its place in an Arabic sentence.
    const host = isolate(siteHost(url));
    switch (state.status) {
      case "checking":
        return {
          state: "busy",
          title: t("agents.create.website.checkingTitle", { host }),
        };
      case "checkFailed":
        return {
          state: "warning",
          title: t("agents.create.website.checkFailedTitle", { host }),
          description: t("agents.create.errors.network"),
          actions: checkAgain,
          next: checkAgain,
        };
      case "queued":
        return {
          state: "busy",
          title: t("agents.create.website.queuedTitle", { host }),
        };
      case "reading":
        return {
          state: "busy",
          title: t("agents.create.website.readingTitle", { host }),
          description: state.isSlow
            ? t("agents.create.website.slowBody")
            : t("agents.create.website.readingBody"),
        };
      case "done":
        return {
          state: "done",
          title: t("agents.create.website.doneTitle", {
            ...counted(state.pages),
            host,
          }),
          description:
            state.skipped > 0
              ? t("setup.try.skipped", counted(state.skipped))
              : undefined,
          actions: seeSources,
        };
      case "failed":
        return {
          state: "failed",
          title: t("agents.create.website.failedTitle", { host }),
          description: state.reason || t("agents.create.errors.server"),
          actions: (
            <>
              <Button
                variant="link"
                className={FACT_LINK}
                onClick={() => actions.onRead(url)}
              >
                {t("agents.create.website.retry")}
              </Button>
              <Button
                variant="link"
                className={FACT_LINK}
                onClick={actions.onChangeAddress}
              >
                {t("setup.try.changeAddress")}
              </Button>
              {addText(t("setup.try.writeBasics"))}
            </>
          ),
          next: addText(t("setup.try.writeBasics")),
          offersText: true,
        };
      case "unknown":
        return {
          state: "busy",
          title: t("agents.create.website.unknownTitle", { host }),
          description: t("agents.create.website.unknownBody"),
          actions: (
            <>
              {checkAgain}
              {known.canReadAgain && (
                <Button
                  variant="link"
                  className={FACT_LINK}
                  onClick={() => actions.onRead(url)}
                >
                  {t("agents.create.website.readAgain")}
                </Button>
              )}
            </>
          ),
        };
    }
  }
}
