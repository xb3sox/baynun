"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Alert, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";
import {
  RecordActions,
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";

import { channels } from "../lib/api";
import {
  isConsentUrl,
  MAILBOX_PROVIDERS,
  mailboxNeedsReconnect,
  mailboxOutcomeOf,
  withoutMailboxOutcome,
} from "../lib/mailboxes";
import { useChannelsErrorText } from "../lib/use-channels-error";
import { StatusBadge } from "./connection-badges";

import type { Mailbox } from "../lib/api";
import type { MailboxOutcome, MailboxProvider } from "../lib/mailboxes";

interface AgentOption {
  id: string;
  name: string;
}

const PROVIDER_LABEL = {
  gmail: "channels.email.mailboxes.providers.gmail",
  outlook: "channels.email.mailboxes.providers.outlook",
} as const satisfies Record<MailboxProvider, string>;

const CONNECT_LABEL = {
  gmail: "channels.email.mailboxes.connectGmail",
  outlook: "channels.email.mailboxes.connectOutlook",
} as const satisfies Record<MailboxProvider, string>;

/**
 * Gmail and Outlook mailboxes (issue #523): instead of forwarding, an admin
 * signs in with Google or Microsoft; new mail then arrives by push and
 * replies go out from the mailbox itself. Hidden while the deployment has
 * the feature off (the list answers 404).
 */
export function EmailMailboxesSection({
  organizationId,
  agents,
  agentsReady,
  part = "all",
  navigate = (url) => window.location.assign(url),
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  /** The connected mailboxes, the sign-in buttons, or both. */
  part?: "list" | "connect" | "all";
  /** Tests replace the top-level navigation to the consent screen. */
  navigate?: (url: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const query = useQuery(channels.queries.mailboxes(organizationId));
  // An unexpected shape (or the feature off) shows nothing.
  const list = Array.isArray(query.data?.mailboxes) ? query.data : null;
  if (!list) return null;

  const connectForm = (
    <ConnectForm
      organizationId={organizationId}
      agents={agents}
      agentsReady={agentsReady}
      providers={list.providers}
      navigate={navigate}
    />
  );
  return (
    <>
      {part === "connect" ? null : <SignInOutcome />}
      {part === "list" ? null : (
        <section
          aria-labelledby="email-mailboxes-title"
          className={cn(
            "flex flex-col gap-3",
            part === "all" && "bg-card rounded-xl border p-4 sm:p-5",
          )}
        >
          <div className="flex flex-col gap-1">
            <h2 id="email-mailboxes-title" className="text-base font-semibold">
              {t("channels.email.mailboxes.title")}
            </h2>
            <p className="text-muted-foreground text-sm">
              {t("channels.email.mailboxes.description")}
            </p>
          </div>
          {connectForm}
        </section>
      )}
      {part !== "connect" && list.mailboxes.length > 0 ? (
        <RecordList
          columns="minmax(0,1.5fr) minmax(0,1fr) 8rem 7rem"
          aria-label={t("channels.email.mailboxes.listLabel")}
        >
          {list.mailboxes.map((mailbox) => (
            <MailboxRow
              key={mailbox.id}
              organizationId={organizationId}
              mailbox={mailbox}
            />
          ))}
        </RecordList>
      ) : null}
    </>
  );
}

/** How the last sign-in went, as the API's callback reported it. */
function SignInOutcome() {
  const { t } = useTranslation("dashboard");
  const [outcome, setOutcome] = useState<MailboxOutcome | null>(() =>
    typeof window === "undefined"
      ? null
      : mailboxOutcomeOf(new URLSearchParams(window.location.search)),
  );
  if (!outcome) return null;

  const dismiss = () => {
    const query = withoutMailboxOutcome(window.location.search);
    window.history.replaceState(
      null,
      "",
      query ? `?${query}` : window.location.pathname,
    );
    setOutcome(null);
  };

  return (
    <Alert
      variant={
        outcome.status === "failed" || outcome.status === "taken"
          ? "destructive"
          : "default"
      }
    >
      {outcome.status === "connected" ? (
        <Icons.CircleCheck aria-hidden="true" />
      ) : (
        <Icons.TriangleAlert aria-hidden="true" />
      )}
      <AlertTitle>
        {t(`channels.email.mailboxes.outcome.${outcome.status}`, {
          provider: t(PROVIDER_LABEL[outcome.provider]),
        })}
      </AlertTitle>
      <div className="col-start-2 mt-2">
        <Button type="button" size="xs" variant="outline" onClick={dismiss}>
          {t("channels.email.mailboxes.outcome.dismiss")}
        </Button>
      </div>
    </Alert>
  );
}

function ConnectForm({
  organizationId,
  agents,
  agentsReady,
  providers,
  navigate,
}: {
  organizationId: string;
  agents: readonly AgentOption[];
  agentsReady: boolean;
  providers: Record<MailboxProvider, boolean>;
  navigate: (url: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useChannelsErrorText();
  const [agentId, setAgentId] = useState("");
  const [isAgentMissing, setIsAgentMissing] = useState(false);
  const start = useMutation({
    ...channels.mutations.startMailboxOAuth,
    onSuccess: ({ url }, { provider }) => {
      if (isConsentUrl(url)) {
        navigate(url);
        return;
      }
      toast.add({
        title: t("channels.email.mailboxes.outcome.failed", {
          provider: t(PROVIDER_LABEL[provider]),
        }),
        type: "error",
      });
    },
    onError: (error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });
  const isAnyConfigured = MAILBOX_PROVIDERS.some((p) => providers[p]);

  const connect = (provider: MailboxProvider) => {
    if (!agentId) {
      setIsAgentMissing(true);
      return;
    }
    start.mutate({ organizationId, provider, agentId });
  };

  return (
    <div className="flex flex-col gap-3">
      {!isAnyConfigured ? (
        <p className="text-muted-foreground text-xs">
          {t("channels.email.mailboxes.notConfigured")}
        </p>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="mailbox-agent">
          {t("channels.email.mailboxes.agent")}
        </Label>
        <Select
          value={agentId}
          onValueChange={(value) => {
            setAgentId(value ?? "");
            setIsAgentMissing(false);
          }}
          disabled={!agentsReady}
        >
          <SelectTrigger
            id="mailbox-agent"
            className="w-full sm:max-w-sm"
            aria-invalid={isAgentMissing}
            aria-describedby={
              isAgentMissing ? "mailbox-agent-error" : undefined
            }
          >
            <SelectValue
              placeholder={t("channels.email.mailboxes.agentPlaceholder")}
            />
          </SelectTrigger>
          <SelectContent>
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={agent.id}>
                {agent.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isAgentMissing ? (
          <p
            id="mailbox-agent-error"
            role="alert"
            className="text-destructive text-xs"
          >
            {t("channels.email.mailboxes.agentRequired")}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {MAILBOX_PROVIDERS.map((provider) => (
          <Button
            key={provider}
            type="button"
            variant="outline"
            disabled={!providers[provider] || start.isPending}
            onClick={() => connect(provider)}
          >
            {start.isPending && start.variables?.provider === provider ? (
              <Spinner aria-hidden="true" />
            ) : (
              <Icons.Mail aria-hidden="true" />
            )}
            {t(CONNECT_LABEL[provider])}
          </Button>
        ))}
      </div>
    </div>
  );
}

function MailboxRow({
  organizationId,
  mailbox,
}: {
  organizationId: string;
  mailbox: Mailbox;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useChannelsErrorText();
  const reconnect = mailboxNeedsReconnect(mailbox);
  const disconnect = useMutation({
    ...channels.mutations.disconnectMailbox,
    onSuccess: async () => {
      toast.add({
        title: t("channels.email.mailboxes.disconnected"),
        type: "success",
      });
      // The disconnect also paused the mailbox's inbox.
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: channels.queries.mailboxes(organizationId).queryKey,
        }),
        queryClient.invalidateQueries({
          queryKey: channels.queries.emailInboxes(organizationId).queryKey,
        }),
      ]);
    },
    onError: (error) => {
      toast.add({ title: errorText(error), type: "error" });
    },
  });
  const provider = t(PROVIDER_LABEL[mailbox.provider]);

  return (
    <RecordRow>
      <div className="min-w-0">
        <bdi
          dir="ltr"
          title={mailbox.accountEmail}
          className="block truncate text-start font-medium"
        >
          {mailbox.accountEmail}
        </bdi>
        {reconnect ? (
          <p role="status" className="text-destructive text-sm">
            {t("channels.email.mailboxes.reconnect", { provider })}
          </p>
        ) : null}
      </div>
      <RecordCell phone="below">{provider}</RecordCell>
      <RecordCell phone="below">
        <StatusBadge status={mailbox.status} />
      </RecordCell>
      <RecordActions>
        <ConfirmDialog
          trigger={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disconnect.isPending}
            >
              {disconnect.isPending ? <Spinner aria-hidden="true" /> : null}
              {t("channels.email.mailboxes.disconnect")}
            </Button>
          }
          title={t("channels.email.mailboxes.disconnectTitle", {
            address: mailbox.accountEmail,
          })}
          description={t("channels.email.mailboxes.disconnectBody")}
          confirmLabel={t("channels.email.mailboxes.disconnect")}
          destructive
          pending={disconnect.isPending}
          onConfirm={() =>
            disconnect.mutate({ organizationId, mailboxId: mailbox.id })
          }
        />
      </RecordActions>
    </RecordRow>
  );
}
