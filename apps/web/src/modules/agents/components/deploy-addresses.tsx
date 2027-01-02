"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { isolate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import {
  isDomainAllowed,
  isValidDomain,
  normalizeDomainInput,
} from "../lib/deploy";
import {
  addAgentDomain,
  agentDomainsKey,
  DomainRequestError,
  removeAgentDomain,
} from "../lib/domains-api";

import type { AllowedDomains, DomainErrorKey } from "../lib/domains-api";
import type { UseQueryResult } from "@tanstack/react-query";

type AllowedDomain = AllowedDomains["domains"][number];

/**
 * The addresses the widget may open on (#1051). Once there is one, the field
 * for more waits behind a button.
 */
export function DeployAddresses({
  orgId,
  agentId,
  query,
  site,
  canEdit,
  buttonVariant,
}: {
  orgId: string;
  agentId: string;
  query: UseQueryResult<AllowedDomains>;
  /** The owner's website, when the agent has read it: offered in the field. */
  site: string | null;
  canEdit: boolean;
  buttonVariant: "default" | "outline";
}) {
  const { t } = useTranslation("dashboard");
  const [isAdding, setIsAdding] = useState(false);
  const [removing, setRemoving] = useState<AllowedDomain | null>(null);

  if (!query.data) {
    return (
      <LoadErrorRow
        title={t("agents.deploy.addressesError")}
        retryLabel={t("agents.retry")}
        onRetry={() => query.refetch()}
      />
    );
  }
  const domains = query.data.domains;
  const isFirst = domains.length === 0;

  return (
    <>
      {!isFirst && (
        <ul className="divide-border flex flex-col divide-y">
          {domains.map((item) => (
            <li
              key={item.id}
              className="flex min-h-9 items-center justify-between gap-3 max-md:min-h-11"
            >
              <bdi dir="ltr" className="min-w-0 break-all">
                {item.domain}
              </bdi>
              {canEdit && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground -me-2"
                  aria-label={t("agents.deploy.removeDomain", {
                    domain: item.domain,
                  })}
                  onClick={() => setRemoving(item)}
                >
                  <Icons.Trash aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!canEdit ? (
        <p className="text-muted-foreground">
          {isFirst && (
            <span className="block">
              {/* The one place that says an address is missing. */}
              {site
                ? t("agents.deploy.statusAddressMissingNamed", {
                    domain: isolate(site),
                  })
                : t("agents.deploy.statusAddressMissing")}
            </span>
          )}
          {t("agents.deploy.domainsReadOnly")}
        </p>
      ) : isFirst || isAdding ? (
        <AddressForm
          orgId={orgId}
          agentId={agentId}
          site={site}
          hint={
            isFirst
              ? t(
                  site
                    ? "agents.deploy.addressHint"
                    : "agents.deploy.domainExample",
                )
              : t("agents.deploy.domainsHint")
          }
          buttonVariant={buttonVariant}
          autoFocus={!isFirst}
          onAdded={() => setIsAdding(false)}
        />
      ) : (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={() => setIsAdding(true)}
        >
          <Icons.Plus aria-hidden />
          {t("agents.deploy.addAnother")}
        </Button>
      )}
      <RemoveAddressDialog
        orgId={orgId}
        agentId={agentId}
        removing={removing}
        others={domains
          .filter((item) => item.id !== removing?.id)
          .map((item) => item.domain)}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}

function AddressForm({
  orgId,
  agentId,
  site,
  hint,
  buttonVariant,
  autoFocus,
  onAdded,
}: {
  orgId: string;
  agentId: string;
  site: string | null;
  hint: string;
  buttonVariant: "default" | "outline";
  autoFocus: boolean;
  onAdded: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  // Null until the owner types: the field then offers the site they added.
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<DomainErrorKey | null>(null);
  const value = typed ?? site ?? "";

  const mutation = useMutation({
    mutationFn: (domain: string) => addAgentDomain(orgId, agentId, domain),
    onSuccess: async () => {
      toast.add({ title: t("agents.deploy.domainAdded"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: agentDomainsKey(orgId, agentId),
      });
      onAdded();
    },
    onError: (e: Error) => {
      setError(e instanceof DomainRequestError ? e.key : "domainError");
    },
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (mutation.isPending) return;
    const domain = normalizeDomainInput(value);
    if (!isValidDomain(domain)) {
      setError("domainInvalid");
      document.getElementById("deploy-domain")?.focus();
      return;
    }
    setError(null);
    mutation.mutate(domain);
  };

  return (
    <form onSubmit={submit} noValidate method="post">
      <Field data-invalid={!!error}>
        {/* The step's title already says it. */}
        <FieldLabel htmlFor="deploy-domain" className="sr-only">
          {t("agents.deploy.domainLabel")}
        </FieldLabel>
        {/* On a phone the line about the field comes before the button. */}
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Input
            id="deploy-domain"
            dir="ltr"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus={autoFocus}
            value={value}
            aria-invalid={error ? true : undefined}
            aria-describedby="deploy-domain-hint"
            onChange={(event) => {
              setTyped(event.target.value);
              setError(null);
            }}
          />
          {error ? (
            <FieldError id="deploy-domain-hint" className="sm:col-span-2">
              {t(`agents.deploy.${error}`)}
            </FieldError>
          ) : (
            <FieldDescription id="deploy-domain-hint" className="sm:col-span-2">
              {hint}
            </FieldDescription>
          )}
          <Button
            type="submit"
            variant={buttonVariant}
            className="sm:col-start-2 sm:row-start-1"
            disabled={mutation.isPending}
          >
            {mutation.isPending && <Spinner aria-hidden />}
            {t("agents.deploy.addDomain")}
          </Button>
        </div>
      </Field>
    </form>
  );
}

/** Says what removing an address does before it is removed. */
function RemoveAddressDialog({
  orgId,
  agentId,
  removing,
  others,
  onClose,
}: {
  orgId: string;
  agentId: string;
  /** The address to remove; null while closed. */
  removing: AllowedDomain | null;
  /** The addresses that stay in the list. */
  others: readonly string[];
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (domainId: string) =>
      removeAgentDomain(orgId, agentId, domainId),
    onSuccess: async () => {
      onClose();
      toast.add({ title: t("agents.deploy.domainRemoved"), type: "success" });
      await queryClient.invalidateQueries({
        queryKey: agentDomainsKey(orgId, agentId),
      });
    },
  });
  const address = removing?.domain ?? "";
  const domain = isolate(address);

  return (
    <ConfirmDialog
      open={removing !== null}
      onOpenChange={(open) => {
        if (open) return;
        mutation.reset();
        onClose();
      }}
      title={t("agents.deploy.removeDomainTitle", { domain })}
      description={
        isDomainAllowed(others, address)
          ? t("agents.deploy.removeDomainCovered", { domain })
          : t("agents.deploy.removeDomainBody", { domain })
      }
      confirmLabel={t("agents.deploy.removeDomainConfirm")}
      destructive
      keepOpen
      pending={mutation.isPending}
      error={
        mutation.error
          ? t(
              `agents.deploy.${mutation.error instanceof DomainRequestError ? mutation.error.key : "domainError"}`,
            )
          : null
      }
      onConfirm={() => removing && mutation.mutate(removing.id)}
    />
  );
}
