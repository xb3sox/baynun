"use client";

import { useQuery } from "@tanstack/react-query";
import { useId } from "react";

import { useTranslation } from "@workspace/i18n";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { Icons } from "@workspace/ui-web/icons";

import { fetchVersions, versionsKey } from "../flows/flows-api";
import { agentModelsQuery, answeringModel } from "../lib/agent-models";
import { AnsweringModel } from "./answering-model";

import type { AgentDetail } from "../lib/api";

type Version = NonNullable<AgentDetail["latestVersion"]>;

interface ChangeValue {
  /** Fits on the row itself. */
  readonly summary: React.ReactNode;
  /** The whole value, where the row can only show the start of it. */
  readonly full?: React.ReactNode;
  /** The row says all of it ("2 → 3"): it is read out, and stays when open. */
  readonly isChange?: boolean;
}

/**
 * One row for each thing that customers will get differently, with the value
 * that goes live. A long one opens. The value it replaces shows where the
 * server tells it: how many flows there are, and the model.
 */
export function PublishChanges({
  orgId,
  agentId,
  version,
  liveModel,
  fields,
  since,
}: {
  orgId: string;
  agentId: string;
  version: Version;
  /** What answers customers today. */
  liveModel: string | null;
  /** Names of the changed settings, as the server gives them. */
  fields: readonly string[];
  /** The live version they differ from. Left out when nothing is compared. */
  since?: number;
}) {
  const { t } = useTranslation("dashboard");
  const headingId = useId();
  const labels: Record<string, string> = {
    systemPrompt: t("agents.review.instructions"),
    modelName: t("agents.review.model"),
    modelProvider: t("agents.review.model"),
    maxTokens: t("agents.review.length"),
    temperature: t("agents.review.temperature"),
    refusalPhrase: t("agents.review.fallback"),
    replyStyle: t("agents.review.style"),
    procedures: t("agents.review.procedures"),
    flows: t("agents.tabs.flows"),
  };
  // A model has two settings behind it, and one row.
  const rows = new Map(
    fields.map((field) => [
      labels[field] ?? t("agents.review.configure"),
      field,
    ]),
  );
  const versions = useQuery({
    queryKey: versionsKey(orgId, agentId),
    queryFn: () => fetchVersions(orgId, agentId),
    enabled: since !== undefined && fields.includes("flows"),
  });
  const valueOf = useVersionValue(orgId, {
    modelName: since === undefined ? null : liveModel,
    flowCount: versions.data?.versions.find(
      (item) => item.versionNumber === since,
    )?.flowCount,
  });

  const list = (
    <ul
      aria-labelledby={since === undefined ? undefined : headingId}
      className="divide-y"
    >
      {[...rows].map(([label, field]) => {
        const value = valueOf(version, field);
        return (
          <li key={label}>
            {value?.full ? (
              // The start of the text shows while the row is closed.
              <Disclosure
                label={label}
                summary={
                  value.isChange ? (
                    value.summary
                  ) : (
                    // Only a glimpse: not part of the button's name, and gone
                    // once the whole text is open below.
                    <span
                      aria-hidden
                      dir="auto"
                      className="block truncate [text-align:-webkit-match-parent] [text-align:match-parent] group-data-panel-open/disclosure:hidden"
                    >
                      {value.summary}
                    </span>
                  )
                }
                contentClassName="text-muted-foreground"
              >
                {value.full}
              </Disclosure>
            ) : (
              <div className="flex min-h-11 items-center justify-between gap-3">
                <span className="shrink-0 font-medium">{label}</span>
                {value && (
                  <span className="text-muted-foreground min-w-0 text-end">
                    {value.summary}
                  </span>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
  if (since === undefined) return list;

  return (
    <div className="pt-3">
      <h3
        id={headingId}
        className="text-muted-foreground text-[0.8125rem] leading-5"
      >
        {t("agents.review.changedSince", { number: since })}
      </h3>
      {list}
    </div>
  );
}

/** What is known of the live version. Left out: only the new value shows. */
interface LiveValues {
  readonly modelName: string | null;
  readonly flowCount: number | undefined;
}

function useVersionValue(orgId: string, live: LiveValues) {
  const { t, i18n } = useTranslation("dashboard");
  const count = (number: number) =>
    number === 0 ? t("agents.review.empty") : String(number);
  /** "2 → 3" when their number changed, else what they are called. */
  const list = (items: readonly { name: string }[], before?: number) => {
    if (before !== undefined && before !== items.length) {
      const change = <FromTo from={count(before)} to={count(items.length)} />;
      return { summary: change, isChange: true };
    }
    const names = items.map((item) => item.name);
    return {
      summary: names.length
        ? new Intl.ListFormat(i18n.language).format(names)
        : count(0),
    };
  };

  return (version: Version, field: string): ChangeValue | undefined => {
    switch (field) {
      case "systemPrompt":
        return {
          summary: version.systemPrompt.slice(0, 120),
          full: <LongText text={version.systemPrompt} />,
        };
      case "refusalPhrase":
        return {
          summary: version.refusalPhrase,
          full: <LongText text={version.refusalPhrase} />,
        };
      case "replyStyle":
        return {
          summary: t(`agents.create.settings.replyStyle.${version.replyStyle}`),
        };
      case "modelName":
      case "modelProvider":
        return {
          summary: (
            <ModelChange
              orgId={orgId}
              from={live.modelName}
              to={version.modelName}
            />
          ),
        };
      case "maxTokens":
        return {
          summary: t("agents.review.lengthValue", {
            number: version.maxTokens,
          }),
        };
      case "temperature":
        return { summary: <bdi>{version.temperature}</bdi> };
      case "procedures":
        return {
          ...list(version.procedures),
          full: version.procedures.length > 0 && (
            <NameList
              items={version.procedures.map(({ id, name, trigger }) => ({
                id,
                name,
                note: trigger,
              }))}
            />
          ),
        };
      case "flows":
        return {
          ...list(version.flows, live.flowCount),
          full: version.flows.length > 0 && (
            <NameList
              items={version.flows.map(({ id, name, nodes }) => ({
                id,
                name,
                note: t("agents.flows.stepCount", { count: nodes.length }),
              }))}
            />
          ),
        };
      default:
        return undefined;
    }
  };
}

/** The value customers get now, and the one that replaces it. */
function FromTo({ from, to }: { from: string; to: string }) {
  const { t } = useTranslation("dashboard");
  return (
    <>
      <span className="sr-only">{t("agents.review.fromTo", { from, to })}</span>
      <span
        aria-hidden
        className="inline-flex max-w-full flex-wrap items-center justify-end gap-x-1.5"
      >
        <bdi>{from}</bdi>
        <Icons.ArrowRight className="size-3.5 shrink-0 rtl:-scale-x-100" />
        <bdi className="text-foreground">{to}</bdi>
      </span>
    </>
  );
}

function ModelChange({
  orgId,
  from,
  to,
}: {
  orgId: string;
  from: string | null;
  to: string;
}) {
  const { data } = useQuery(agentModelsQuery(orgId));
  const before = data && from ? answeringModel(from, data).model : null;
  const after = data && answeringModel(to, data).model;
  // Two stored names can end at the same model: then nothing to compare.
  if (!before || !after || before === after)
    return <AnsweringModel orgId={orgId} stored={to} />;
  return <FromTo from={before} to={after} />;
}

function LongText({ text }: { text: string }) {
  return (
    <p dir="auto" className="whitespace-pre-wrap">
      {text}
    </p>
  );
}

function NameList({
  items,
}: {
  items: readonly { id: string; name: string; note: string }[];
}) {
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item) => (
        // A name in the other language starts where the page starts.
        <li
          key={item.id}
          className="flex flex-col *:[text-align:-webkit-match-parent] *:[text-align:match-parent]"
        >
          <span dir="auto" className="text-foreground">
            {item.name}
          </span>
          <span dir="auto">{item.note}</span>
        </li>
      ))}
    </ul>
  );
}
