"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { KnowledgeFilesTab } from "./knowledge-files-tab";
import { KnowledgeQaTab } from "./knowledge-qa-tab";
import { KnowledgeTextTab } from "./knowledge-text-tab";
import { KnowledgeWebsiteTab } from "./knowledge-website-tab";
import { SeasonPackTab } from "./season-pack-tab";

import type { useKnowledgeUploads } from "../hooks/use-knowledge-uploads";
import type { useWebsiteReader } from "../hooks/use-website-reader";
import type { AgentLanguage } from "../lib/create-flow";
import type { SourceTab } from "../lib/knowledge";
import type { KnowledgeSource } from "../lib/knowledge-api";

const TAB_ICONS: Record<SourceTab, React.ReactNode> = {
  website: <Icons.Globe2 aria-hidden />,
  files: <Icons.FileText aria-hidden />,
  text: <Icons.StickyNote aria-hidden />,
  qa: <Icons.MessageCircleQuestion aria-hidden />,
  apps: <Icons.Plug aria-hidden />,
  pack: <Icons.Copy aria-hidden />,
};

/** Rows without a hole: three and three, three and two, or two and two. */
const isWideTile = (index: number, count: number) =>
  count === 4 || (count === 5 && index > 2);

/** On a phone a part takes all the height, so its button is at the bottom. */
const PANEL = "max-sm:flex max-sm:flex-1 max-sm:flex-col";

/**
 * One place to add knowledge. Every part stays mounted, also while the sheet
 * is closed, so a half-written text or Q&A is not lost by a click beside it.
 */
export function KnowledgeAddSheet({
  open,
  onOpenChange,
  tabs,
  tab,
  onTabChange,
  orgId,
  agentId,
  language,
  sources,
  reader,
  uploads,
  apps,
  onTest,
  finalFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What this person can add here, in order. */
  tabs: readonly SourceTab[];
  tab: SourceTab;
  onTabChange: (tab: SourceTab) => void;
  orgId: string;
  agentId: string;
  /** The agent's language, for the ready-made answers. */
  language: AgentLanguage;
  sources: readonly KnowledgeSource[];
  reader: ReturnType<typeof useWebsiteReader>;
  uploads: ReturnType<typeof useKnowledgeUploads>;
  /** The Apps part: it belongs to the page, which opens what they hold. */
  apps: React.ReactNode;
  /** Opens the test chat. */
  onTest: () => void;
  /** Where the focus goes when the sheet closes. */
  finalFocus: () => HTMLElement | null;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const close = () => onOpenChange(false);
  // The test chat may be a sheet too: this one goes first.
  const testNow = () => {
    close();
    onTest();
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        size="md"
        finalFocus={finalFocus}
        portal={{ keepMounted: true }}
      >
        <SheetHeader>
          <SheetTitle>{t("agents.sources.sheet.title")}</SheetTitle>
        </SheetHeader>
        <SheetBody>
          <Tabs
            value={tab}
            onValueChange={(value) => {
              const next = tabs.find((name) => name === value);
              if (next) onTabChange(next);
            }}
            className="gap-5 max-sm:flex-1"
          >
            <TabsList
              variant="static"
              aria-label={t("agents.sources.sheet.tabsLabel")}
              className="grid w-full grid-cols-6"
            >
              {tabs.map((name, index) => (
                <TabsTrigger
                  key={name}
                  value={name}
                  className={cn(
                    "col-span-2 flex-col gap-1 px-1 group-data-[variant=static]/tabs-list:min-h-16 focus-visible:-outline-offset-2",
                    isWideTile(index, tabs.length) && "col-span-3",
                  )}
                >
                  {TAB_ICONS[name]}
                  {t(`agents.sources.tabs.${name}`)}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="website" keepMounted className={PANEL}>
              <KnowledgeWebsiteTab
                sources={sources}
                reader={reader}
                onTest={testNow}
              />
            </TabsContent>
            <TabsContent value="files" keepMounted className={PANEL}>
              <KnowledgeFilesTab uploads={uploads} onTest={testNow} />
            </TabsContent>
            <TabsContent value="text" keepMounted className={PANEL}>
              <KnowledgeTextTab
                orgId={orgId}
                agentId={agentId}
                onAdded={close}
                onTest={onTest}
              />
            </TabsContent>
            <TabsContent value="qa" keepMounted className={PANEL}>
              <KnowledgeQaTab
                orgId={orgId}
                agentId={agentId}
                onAdded={close}
                onTest={onTest}
              />
            </TabsContent>
            {tabs.includes("apps") && (
              <TabsContent value="apps">{apps}</TabsContent>
            )}
            {tabs.includes("pack") && (
              <TabsContent value="pack" keepMounted className={PANEL}>
                <SeasonPackTab
                  orgId={orgId}
                  agentId={agentId}
                  language={language}
                  uiLanguage={i18n.language === "ar" ? "ar" : "en"}
                  sources={sources}
                  onAdded={close}
                  onTest={onTest}
                />
              </TabsContent>
            )}
          </Tabs>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
