"use client";

import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertTitle } from "@workspace/ui-web/alert";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { fetchQaPairs, qaPairsKey } from "../lib/knowledge-api";
import { KnowledgeQaTab } from "./knowledge-qa-tab";

import type { KnowledgeSource } from "../lib/knowledge-api";

/** Edits a Q&A set's pairs in place; saving reindexes the set. */
export function KnowledgeQaEditSheet({
  orgId,
  agentId,
  source,
  onClose,
}: {
  orgId: string;
  agentId: string;
  source: KnowledgeSource | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");

  return (
    <Sheet open={source !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="data-[side=left]:w-full data-[side=right]:w-full data-[side=left]:sm:max-w-lg data-[side=right]:sm:max-w-lg">
        <SheetHeader className="pe-12">
          <SheetTitle className="font-heading text-lg">
            {t("agents.sources.qa.edit.title")}
            {source && (
              <>
                {": "}
                <bdi dir="auto">{source.name}</bdi>
              </>
            )}
          </SheetTitle>
          <SheetDescription>
            {t("agents.sources.qa.edit.description")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 pb-6">
          {source && (
            <EditForm
              key={source.id}
              orgId={orgId}
              agentId={agentId}
              sourceId={source.id}
              onSaved={onClose}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function EditForm({
  orgId,
  agentId,
  sourceId,
  onSaved,
}: {
  orgId: string;
  agentId: string;
  sourceId: string;
  onSaved: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const pairs = useQuery({
    queryKey: qaPairsKey(orgId, agentId, sourceId),
    queryFn: () => fetchQaPairs(orgId, agentId, sourceId),
    // The form copies the pairs once, so each opening reads the saved set
    // fresh (nothing cached) and a refetch never changes what is being typed.
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  if (pairs.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (pairs.isError) {
    return (
      <Alert variant="destructive">
        <Icons.TriangleAlert />
        <AlertTitle className="line-clamp-none">
          {t("agents.sources.qa.edit.loadFailed")}
        </AlertTitle>
      </Alert>
    );
  }

  // No stored pairs (purged, or never indexed): saving would replace the set
  // with whatever is typed, so there is nothing to edit here.
  if (pairs.data.length === 0) {
    return (
      <Alert>
        <Icons.Info />
        <AlertTitle className="line-clamp-none">
          {t("agents.sources.qa.edit.noPairs")}
        </AlertTitle>
      </Alert>
    );
  }

  return (
    <KnowledgeQaTab
      orgId={orgId}
      agentId={agentId}
      edit={{ sourceId, pairs: pairs.data }}
      onAdded={onSaved}
    />
  );
}
