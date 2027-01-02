"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { KnowledgeFilesTab } from "../components/knowledge-files-tab";
import { KnowledgeTextTab } from "../components/knowledge-text-tab";
import { freeName } from "../lib/create-flow";
import { summarizeKnowledge } from "../lib/knowledge";
import { summarize } from "../lib/upload-queue";
import { siteHost } from "./site-host";
import { StepActions } from "./step-actions";
import { StepHeading } from "./step-heading";
import { WebsiteForm } from "./website-form";

import type { useKnowledgeUploads } from "../hooks/use-knowledge-uploads";
import type { useSiteReading } from "./use-site-reading";

export type KnowledgeTab = "text" | "website" | "files";

interface KnowledgeStepProps {
  readonly headingRef: React.Ref<HTMLHeadingElement>;
  readonly orgId: string;
  readonly agentId: string;
  readonly site: string | null;
  readonly known: ReturnType<typeof useSiteReading>;
  readonly uploads: ReturnType<typeof useKnowledgeUploads>;
  readonly tab: KnowledgeTab;
  readonly onTab: (tab: KnowledgeTab) => void;
  /** A text is still being added: leaving now would lose it. */
  readonly isBusy: boolean;
  readonly onRead: (url: string) => void;
  readonly onNext: () => void;
}

/** A few facts by hand, for a business without a readable website. */
export function KnowledgeStep({
  headingRef,
  orgId,
  agentId,
  site,
  known,
  uploads,
  tab,
  onTab,
  isBusy,
  onRead,
  onNext,
}: KnowledgeStepProps) {
  const { t } = useTranslation("dashboard");
  const sources = known.sources.data ?? [];
  const { ready, processing } = summarizeKnowledge(sources);
  const hasKnowledge = ready + processing > 0;
  const files = summarize(uploads.items);

  const otherwise = (
    <Button
      variant={hasKnowledge ? "outline" : "ghost"}
      disabled={isBusy}
      onClick={onNext}
    >
      {hasKnowledge
        ? t("agents.create.knowledge.next")
        : t("agents.create.knowledge.skip")}
    </Button>
  );

  return (
    <section
      aria-labelledby="create-step-heading"
      className="flex flex-col gap-6"
    >
      <StepHeading
        ref={headingRef}
        title={t("agents.create.knowledge.title")}
        description={t("agents.create.knowledge.description")}
      />

      <Tabs value={tab} onValueChange={onTab} className="gap-5">
        <TabsList
          aria-label={t("agents.create.knowledge.tabsLabel")}
          // 44 px to touch, inside the list's own edge.
          className="max-md:group-data-horizontal/tabs:h-12 pointer-coarse:group-data-horizontal/tabs:h-12"
        >
          <TabsTrigger value="text">
            {t("agents.create.knowledge.textTab")}
          </TabsTrigger>
          <TabsTrigger value="website">
            {t("agents.create.knowledge.websiteTab")}
          </TabsTrigger>
          <TabsTrigger value="files">{t("setup.basics.filesTab")}</TabsTrigger>
        </TabsList>
        <TabsContent value="text" keepMounted>
          <KnowledgeTextTab
            orgId={orgId}
            agentId={agentId}
            firstRun={{
              name: freeName(
                t("setup.basics.name"),
                sources.map((source) => source.name),
              ),
              label: t("setup.basics.label"),
              placeholder: t("setup.basics.placeholder"),
              submit: t("setup.basics.save"),
              otherwise,
            }}
            onAdded={onNext}
          />
        </TabsContent>
        <TabsContent value="website" keepMounted>
          <WebsiteForm
            initial={site ? siteHost(site) + pathOf(site) : ""}
            isReading={known.isReading}
            onSubmit={onRead}
            otherwise={otherwise}
          />
        </TabsContent>
        <TabsContent value="files" className="flex flex-col gap-4">
          <KnowledgeFilesTab uploads={uploads} onTest={onNext} />
          {/* Files that are read bring a way on of their own. */}
          {(files.ready === 0 || files.active > 0) && (
            <StepActions
              // Alone in its row, its words start where the box starts.
              className={cn(!hasKnowledge && "sm:-ms-3.5")}
            >
              {otherwise}
            </StepActions>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

/** The rest of the address, as nobody types the bare slash. */
function pathOf(site: string): string {
  const { pathname, search } = new URL(site);
  return pathname === "/" ? search : pathname + search;
}
