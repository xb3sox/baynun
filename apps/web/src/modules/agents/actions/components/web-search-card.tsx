"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useTranslation } from "@workspace/i18n";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";

import { BehaviourSection } from "../../behaviour/behaviour-section";
import { useApiErrorText } from "../../hooks/use-api-error-text";
import { ApiError } from "../../lib/api-error";
import {
  fetchWebSearch,
  MAX_WEB_SEARCH_DOMAINS,
  saveWebSearch,
  webSearchKey,
} from "../lib/actions-api";
import { SavedChips } from "./saved-chips";

import type { WebSearchSettings } from "../lib/actions-api";

const ID = "web-search";

/**
 * Issue #509: the agent may search the web and read a page when its
 * knowledge base has no answer, limited to the listed sites (and their
 * subdomains). The API normalizes each site (Arabic names are stored in
 * their ASCII form) and rejects anything that is not a public domain.
 */
export function WebSearchCard({
  orgId,
  agentId,
  canManage,
}: {
  orgId: string;
  agentId: string;
  /** The member has `agent:tools`; others see the settings read-only. */
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const query = useQuery({
    queryKey: webSearchKey(orgId, agentId),
    queryFn: () => fetchWebSearch(orgId, agentId),
    enabled: !!orgId,
  });

  return (
    <BehaviourSection
      id={ID}
      title={t("agents.actions.webSearch.title")}
      applies={canManage ? "saved" : undefined}
    >
      {query.data ? (
        <WebSearchSettingsForm
          orgId={orgId}
          agentId={agentId}
          settings={query.data}
          canManage={canManage}
        />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("agents.actions.webSearch.loadError")}
          fix={errorText(query.error)}
          retryLabel={t("agents.retry")}
          onRetry={() => query.refetch()}
        />
      ) : (
        <Bone className="h-12 w-full" />
      )}
    </BehaviourSection>
  );
}

function WebSearchSettingsForm({
  orgId,
  agentId,
  settings,
  canManage,
}: {
  orgId: string;
  agentId: string;
  settings: WebSearchSettings;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const save = useMutation({
    mutationFn: (next: { enabled: boolean; domains: string[] }) =>
      saveWebSearch(orgId, agentId, next),
    onSuccess: (saved) => {
      queryClient.setQueryData(webSearchKey(orgId, agentId), saved);
      toast.add({
        title: t("agents.actions.webSearch.saved"),
        type: "success",
      });
    },
    // Shown translated below; skips the default raw-message toast.
    onError: () => undefined,
  });
  const { available, quota } = settings;
  const { enabled, domains } =
    save.isPending && save.variables ? save.variables : settings;

  return (
    <div className="flex flex-col gap-4">
      <SettingRow
        label={t("agents.actions.webSearch.enabled")}
        htmlFor={ID}
        descriptionId={`${ID}-hint`}
        description={t(
          available
            ? "agents.actions.webSearch.description"
            : "agents.actions.webSearch.unavailable",
        )}
      >
        {canManage ? (
          <Switch
            id={ID}
            checked={enabled}
            disabled={!available}
            aria-describedby={`${ID}-hint`}
            onCheckedChange={(next) => {
              if (!save.isPending) save.mutate({ enabled: next, domains });
            }}
          />
        ) : (
          <StatusDot tone={enabled ? "success" : "neutral"}>
            {t(`agents.actions.state.${enabled ? "on" : "off"}`)}
          </StatusDot>
        )}
      </SettingRow>
      {save.error ? (
        <p role="alert" className="text-destructive text-sm">
          {isInvalidDomainError(save.error)
            ? t("agents.actions.webSearch.invalidDomain")
            : errorText(save.error)}
        </p>
      ) : null}
      {canManage && available ? (
        <Field>
          <FieldLabel htmlFor={`${ID}-sites`}>
            {t("agents.actions.webSearch.domainsLabel")}
          </FieldLabel>
          <SavedChips
            id={`${ID}-sites`}
            value={domains}
            inputMode="url"
            maxItems={MAX_WEB_SEARCH_DOMAINS}
            placeholder={t("agents.actions.webSearch.domainsPlaceholder")}
            removeLabel={(domain) =>
              t("agents.actions.webSearch.removeDomain", { domain })
            }
            isInvalid={isInvalidDomainError(save.error)}
            describedBy={`${ID}-sites-hint`}
            onChange={(next) => {
              if (next.join() !== domains.join()) {
                save.mutate({ enabled, domains: next });
              }
            }}
          />
          <FieldDescription id={`${ID}-sites-hint`}>
            {t("agents.actions.webSearch.domainsHint")}
          </FieldDescription>
        </Field>
      ) : available ? (
        <div className="text-sm">
          <p className="font-medium">
            {t("agents.actions.webSearch.domainsLabel")}
          </p>
          <p className="text-muted-foreground flex flex-wrap gap-x-3">
            {domains.length > 0
              ? domains.map((domain) => <bdi key={domain}>{domain}</bdi>)
              : t("agents.actions.webSearch.anyDomain")}
          </p>
        </div>
      ) : null}
      {available ? (
        <p className="text-muted-foreground text-sm tabular-nums">
          {t("agents.actions.webSearch.usage", {
            used: quota.used,
            limit: quota.limit,
          })}
        </p>
      ) : null}
    </div>
  );
}

function isInvalidDomainError(error: unknown): boolean {
  return error instanceof ApiError && error.code === "web.invalid_domain";
}
