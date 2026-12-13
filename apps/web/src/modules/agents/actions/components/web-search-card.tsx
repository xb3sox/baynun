"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { Switch } from "@workspace/ui-web/switch";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { useApiErrorText } from "../../hooks/use-api-error-text";
import { ApiError } from "../../lib/api-error";
import {
  fetchWebSearch,
  MAX_WEB_SEARCH_DOMAINS,
  saveWebSearch,
  webSearchKey,
} from "../lib/actions-api";

import type { WebSearchSettings } from "../lib/actions-api";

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
    <section
      aria-labelledby="web-search-title"
      className="bg-card flex flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex flex-col gap-1">
        <h2
          id="web-search-title"
          className="flex items-center gap-2 text-lg font-semibold"
        >
          <Icons.Globe2 aria-hidden className="size-4" />
          {t("agents.actions.webSearch.title")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("agents.actions.webSearch.description")}
        </p>
      </div>

      {query.isPending ? (
        <Skeleton className="h-10 w-full" />
      ) : query.isError ? (
        <LoadErrorRow
          title={t("agents.actions.webSearch.loadError")}
          fix={errorText(query.error)}
          retryLabel={t("agents.retry")}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <WebSearchSettingsForm
          orgId={orgId}
          agentId={agentId}
          settings={query.data}
          canManage={canManage}
        />
      )}
    </section>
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
  const [draft, setDraft] = useState("");
  const [isDraftInvalid, setDraftInvalid] = useState(false);
  const inputId = `web-search-domain-${agentId}`;
  const isEditable = canManage && settings.available;

  const save = useMutation({
    mutationFn: (next: { enabled: boolean; domains: string[] }) =>
      saveWebSearch(orgId, agentId, next),
    onSuccess: (saved) => {
      queryClient.setQueryData(webSearchKey(orgId, agentId), saved);
      toast.add({
        title: t("agents.actions.webSearch.saved"),
        type: "success",
      });
      setDraft("");
    },
    // Shown translated below; skips the default raw-message toast.
    onError: () => undefined,
  });
  const hasDomainError = isDraftInvalid || isInvalidDomainError(save.error);

  const addDomain = () => {
    const domain = draft.trim();
    const isFull = settings.domains.length >= MAX_WEB_SEARCH_DOMAINS;
    setDraftInvalid(!domain || isFull);
    if (!domain || isFull) return;
    save.mutate({
      enabled: settings.enabled,
      domains: [...settings.domains, domain],
    });
  };

  return (
    <div className="flex flex-col gap-3">
      {!settings.available && (
        <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
          <Icons.Info aria-hidden className="size-3.5 shrink-0" />
          {t("agents.actions.webSearch.unavailable")}
        </p>
      )}
      {settings.available && !canManage && (
        <p className="text-muted-foreground flex items-center gap-1.5 text-sm">
          <Icons.Lock aria-hidden className="size-3.5 shrink-0" />
          {t("agents.actions.webSearch.readOnly")}
        </p>
      )}

      {canManage ? (
        <label className="flex items-center gap-3 text-sm font-medium">
          <Switch
            checked={settings.enabled}
            disabled={!isEditable || save.isPending}
            onCheckedChange={(enabled) =>
              save.mutate({ enabled, domains: settings.domains })
            }
          />
          {t("agents.actions.webSearch.enabled")}
        </label>
      ) : (
        <p className="flex items-center gap-2 text-sm font-medium">
          {t("agents.actions.webSearch.enabled")}
          <Badge variant={settings.enabled ? "success" : "outline"}>
            {t(`agents.actions.state.${settings.enabled ? "on" : "off"}`)}
          </Badge>
        </p>
      )}

      <div className="flex flex-col gap-1">
        <span className="text-muted-foreground text-xs">
          {t("agents.actions.webSearch.domainsLabel")}
        </span>
        {settings.domains.length > 0 ? (
          <ul
            aria-label={t("agents.actions.webSearch.domainsOf")}
            className="flex flex-wrap gap-1.5"
          >
            {settings.domains.map((domain) => (
              <li
                key={domain}
                dir="auto"
                className="bg-muted flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-xs"
              >
                {domain}
                {isEditable && (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={save.isPending}
                    aria-label={t("agents.actions.webSearch.removeDomain", {
                      domain,
                    })}
                    onClick={() =>
                      save.mutate({
                        enabled: settings.enabled,
                        domains: settings.domains.filter(
                          (item) => item !== domain,
                        ),
                      })
                    }
                  >
                    <Icons.X />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-xs">
            {t("agents.actions.webSearch.anyDomain")}
          </p>
        )}
        <p className="text-muted-foreground text-xs">
          {t("agents.actions.webSearch.domainsHint")}
        </p>
      </div>

      {isEditable && (
        <form
          noValidate
          className="flex flex-col gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending) addDomain();
          }}
        >
          <div className="flex gap-2">
            <Input
              id={inputId}
              dir="auto"
              autoComplete="off"
              value={draft}
              placeholder={t("agents.actions.webSearch.domainsPlaceholder")}
              aria-label={t("agents.actions.webSearch.addDomainLabel")}
              aria-invalid={hasDomainError}
              aria-describedby={hasDomainError ? `${inputId}-error` : undefined}
              className="h-8 max-w-xs"
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={save.isPending}
            >
              {save.isPending ? <Spinner aria-hidden /> : <Icons.Plus />}
              {t("agents.actions.webSearch.addDomain")}
            </Button>
          </div>
          {hasDomainError && (
            <p
              id={`${inputId}-error`}
              className="text-destructive text-xs"
              role="alert"
            >
              {t("agents.actions.webSearch.invalidDomain")}
            </p>
          )}
        </form>
      )}

      {save.isError && !isInvalidDomainError(save.error) && (
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertDescription>{errorText(save.error)}</AlertDescription>
        </Alert>
      )}

      <p className="text-muted-foreground text-xs">
        {t("agents.actions.webSearch.usage", {
          used: settings.quota.used,
          limit: settings.quota.limit,
        })}
      </p>
    </div>
  );
}

function isInvalidDomainError(error: unknown): boolean {
  return error instanceof ApiError && error.code === "web.invalid_domain";
}
