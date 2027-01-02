"use client";

import { useTranslation } from "@workspace/i18n";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { Bone } from "~/modules/common/states/skeletons";

import { useReasonText } from "../hooks/use-reason-text";
import {
  formatBytes,
  isolate,
  sourceKind,
  sourceOrigin,
} from "../lib/knowledge";

import type { SourceOrigin } from "../lib/knowledge";
import type { KnowledgeSource } from "../lib/knowledge-api";
import type { SourceProblem, SourceState } from "../lib/knowledge-state";

const ORIGIN_ICONS: Record<SourceOrigin, React.ReactNode> = {
  file: <Icons.FileText />,
  url: <Icons.Globe2 />,
  text: <Icons.StickyNote />,
  qa: <Icons.MessageCircleQuestion />,
  salla: <Icons.Store />,
  zid: <Icons.Store />,
  notion: <Icons.BookOpen />,
  googleDrive: <Icons.FileText />,
};

export function SourceIcon({ source }: { readonly source: KnowledgeSource }) {
  return (
    <span
      aria-hidden
      className="text-muted-foreground flex h-5 shrink-0 items-center [&_svg]:size-4"
    >
      {ORIGIN_ICONS[sourceOrigin(source)]}
    </span>
  );
}

const STATE_TONES = {
  attention: "warning",
  failed: "danger",
  ready: "success",
} as const;

/** The one word on a source; a bar while the check has not answered yet. */
export function SourceStatus({
  state,
}: {
  readonly state: SourceState | null;
}) {
  const { t } = useTranslation("dashboard");
  if (state === null) return <Bone className="h-3 w-14 rounded-full" />;
  const word = t(`agents.sources.status.${state}`);
  if (state === "processing") {
    return (
      // `align-bottom`: on one line with the words that follow it in a row.
      <span className="inline-flex min-w-0 items-center gap-1.5 align-bottom">
        <Spinner aria-hidden className="text-primary size-3.5" />
        {word}
      </span>
    );
  }
  return (
    <StatusDot tone={STATE_TONES[state]} className="text-[length:inherit]">
      {word}
    </StatusDot>
  );
}

/** Everything a source's row and sheet say about it, in plain words. */
export function useSourceWords() {
  const { t, i18n } = useTranslation("dashboard");
  const reasonText = useReasonText();
  const number = new Intl.NumberFormat(i18n.language, {
    numberingSystem: "latn",
  });

  // Isolated: an unknown reason is the server's own English sentence.
  const failure = (reason: string) =>
    isolate(reasonText(reason) || t("agents.sources.list.noReason"));

  return {
    number,
    /** The API's own reason for a failed reading, in the page's language. */
    failure,
    origin: (source: KnowledgeSource) =>
      t(`agents.sources.kind.${sourceOrigin(source)}`),
    size: (source: KnowledgeSource) => {
      const bytes = metaNumber(source, "sizeBytes");
      return bytes === null || sourceKind(source.type) === "url"
        ? null
        : formatBytes(bytes, i18n.language);
    },
    pages: (source: KnowledgeSource) => {
      const count = metaNumber(source, "pagesCount");
      return count === null || sourceKind(source.type) !== "url"
        ? null
        : t("agents.sources.list.pageCount", {
            count,
            formatted: number.format(count),
          });
    },
    /** The problem in a few words, for a row. */
    short: (problem: SourceProblem) => {
      switch (problem.kind) {
        case "failed":
          return failure(problem.reason);
        case "slow":
          return t("agents.sources.list.stalledShort");
        case "refreshFailed":
          return t("agents.sources.list.refreshFailedShort");
        case "duplicate":
        case "conflicting":
          return problem.other
            ? t(`agents.sources.health.${problem.kind}.shortNamed`, {
                name: nameOf(problem),
              })
            : t(`agents.sources.health.${problem.kind}.short`);
        default:
          return t(`agents.sources.health.${problem.kind}.short`);
      }
    },
    /** The problem as a sentence, for the source's own sheet. */
    reason: (problem: SourceProblem) => {
      switch (problem.kind) {
        case "failed":
          return failure(problem.reason);
        case "slow":
          return t("agents.sources.list.stalled");
        case "refreshFailed":
          return t("agents.sources.list.refreshFailed");
        default:
          return t(`agents.sources.health.${problem.kind}.reason`, {
            name: nameOf(problem),
          });
      }
    },
  };
}

/** Isolated, so a name in the other script keeps its own direction. */
const nameOf = (problem: SourceProblem) =>
  "other" in problem && problem.other ? isolate(problem.other.name) : "";

export function metaNumber(
  source: KnowledgeSource,
  key: "sizeBytes" | "pagesCount",
): number | null {
  const value = source.metadata?.[key];
  return typeof value === "number" ? value : null;
}
