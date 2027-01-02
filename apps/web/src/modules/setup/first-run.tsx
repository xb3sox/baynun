"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { pathsConfig } from "~/config/paths";
import { useLocaleRouter } from "~/modules/common/hooks/use-locale-router";

import { buildFlowSearch } from "../agents/lib/create-flow";
import { DetailsQuestion } from "./details-question";
import { saveDraft, templateOf, useSetupDraft } from "./draft";
import { SetupFrame } from "./setup-frame";
import { SetupStage } from "./setup-stage";
import { SiteQuestion } from "./site-question";
import { useCreateEverything } from "./use-create-everything";

import type { AgentLanguage } from "../agents/lib/create-flow";
import type { Workspace } from "./create-workspace";
import type { SetupUser } from "./setup-menu";

interface FirstRunProps {
  readonly user: SetupUser;
  /** The workspace the agent goes in; `null` makes one with it. */
  readonly workspace: Workspace | null;
  /** `false` also when that could not be checked: then it is asked again. */
  readonly hasAcceptedAgreement: boolean;
  readonly plansHref?: string;
  /** The shop link the person gave on the waitlist: a start, not an answer. */
  readonly knownSite?: string | null;
}

/** Two questions, then the workspace and the agent are made in one go. */
export function FirstRun({
  user,
  workspace,
  hasAcceptedAgreement,
  plansHref,
  knownSite,
}: FirstRunProps) {
  const { t, i18n } = useTranslation("dashboard");
  const pageLanguage: AgentLanguage = i18n.language === "ar" ? "ar" : "en";
  const router = useLocaleRouter();
  const pathname = usePathname();
  const draft = useSetupDraft(user.id);
  const address =
    draft?.site === undefined && !draft?.address
      ? (knownSite ?? "")
      : draft.address;
  const create = useCreateEverything(user.id, workspace, (created) => {
    router.replace(
      `${pathsConfig.setup.organization(created.workspace.slug)}${buildFlowSearch(
        {
          step: draft?.site ? "preview" : "knowledge",
          agentId: created.agentId,
          language: draft?.language ?? pageLanguage,
          site: draft?.site ?? null,
        },
      )}`,
    );
  });

  // Both questions are here already: no wait for the server in between.
  const ask = (next: "site" | "details") =>
    window.history.pushState(null, "", `${pathname}?q=${next}`);
  // The second question needs an answer to the first.
  const isDetails =
    useSearchParams().get("q") === "details" && draft?.site !== undefined;
  const question = isDetails ? "details" : "site";
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shown = useRef<string | null>(null);
  const isReady = draft !== null;
  const [typed, setTyped] = useState<string | null>(null);
  const language = draft?.language ?? pageLanguage;
  useEffect(() => {
    if (!isReady) return;
    // The website field takes the focus itself where there is a keyboard.
    if (shown.current === "site") headingRef.current?.focus();
    shown.current = question;
  }, [isReady, question]);

  return (
    <SetupFrame
      user={user}
      steps={{ current: "start", isBusy: create.phase !== null }}
      laterHref={
        create.workspace
          ? pathsConfig.dashboard.organization(create.workspace.slug).index
          : undefined
      }
    >
      <SetupStage
        preview={{
          address: isDetails ? (draft?.site ?? null) : (typed ?? address),
          businessName:
            workspace?.name ?? (isDetails ? draft?.businessName : undefined),
          agentName:
            draft?.agentName || t("agents.create.start.namePlaceholder"),
          language,
          questions: templateOf(draft?.template).questions[language],
        }}
      >
        {!draft ? (
          <QuestionSkeleton />
        ) : question === "site" ? (
          <SiteQuestion
            initial={address}
            headingRef={headingRef}
            isNewBusiness={!workspace}
            onType={setTyped}
            onAnswer={(answer) => {
              saveDraft(user.id, answer);
              ask("details");
            }}
          />
        ) : (
          <DetailsQuestion
            draft={draft}
            headingRef={headingRef}
            isNewBusiness={!workspace}
            hasAcceptedAgreement={hasAcceptedAgreement}
            pageLanguage={pageLanguage}
            phase={create.phase}
            error={create.error}
            plansHref={plansHref}
            onChange={(changes) => saveDraft(user.id, changes)}
            onChangeSite={() => ask("site")}
            onSubmit={(answers) => void create.run(answers)}
          />
        )}
      </SetupStage>
    </SetupFrame>
  );
}

/** The first question's shape, until this tab's answers are read. */
export function QuestionSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-6">
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-7 w-60" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-11 w-full" />
      <Skeleton className="h-9 w-24 max-md:h-11" />
    </div>
  );
}
