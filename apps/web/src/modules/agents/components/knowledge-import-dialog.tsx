"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { neverLoaded } from "~/modules/inbox/lib/api";

import { sourcesKey } from "../lib/knowledge-api";
import {
  connectorApi,
  errorKey,
  IMPORT_SCHEDULES,
  MAX_ITEMS_PER_IMPORT,
} from "../lib/knowledge-connectors";

import type {
  Connector,
  ConnectorItem,
  ImportSchedule,
} from "../lib/knowledge-connectors";

/** A connector picked in its own window (Google Picker) lists nothing. */
const noItems = async (): Promise<ConnectorItem[]> => [];

/**
 * Choosing what to import. Drive opens Google Picker first, on its own and
 * never over a window of ours, then the dialog with what was chosen; Notion's
 * pages are listed in the dialog itself.
 */
export function useConnectorImport(orgId: string, agentId: string) {
  const { t, i18n } = useTranslation("dashboard");
  const [importing, setImporting] = useState<{
    connector: Connector;
    chosen: readonly ConnectorItem[];
  } | null>(null);
  const choose = useMutation({
    mutationFn: async (connector: Connector) =>
      (await connectorApi(connector, orgId).pick?.(i18n.language)) ?? null,
    onSuccess: (chosen, connector) => {
      // Google Picker was closed without a choice.
      if (chosen?.length === 0) return;
      setImporting({ connector, chosen: chosen ?? [] });
    },
    onError: (error) => toast.add({ title: t(errorKey(error)), type: "error" }),
  });

  return {
    choose: (connector: Connector) => choose.mutate(connector),
    /** Google Picker is being opened for this one. */
    choosing: choose.isPending ? choose.variables : null,
    dialog: importing ? (
      <ImportDialog
        {...importing}
        orgId={orgId}
        agentId={agentId}
        onClose={() => setImporting(null)}
      />
    ) : null,
  };
}

/** Lists the connector's pages or files; imports the ones ticked. */
function ImportDialog({
  connector,
  chosen,
  orgId,
  agentId,
  onClose,
}: {
  connector: Connector;
  /** Items already chosen in Google Picker (Drive); files start ticked. */
  chosen: readonly ConnectorItem[];
  orgId: string;
  agentId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const calls = connectorApi(connector, orgId);
  const scheduleId = useId();
  const keyPrefix = `agents.sources.connectors.${connector}` as const;
  const items = useQuery({
    queryKey: ["knowledge-connector-items", orgId, connector],
    queryFn: calls.list ?? noItems,
    enabled: calls.list !== null,
    retry: false,
  });
  // A new attempt clears the error, while its reason is still on the screen.
  const [lastError, setLastError] = useState(items.error);
  if (items.error && items.error !== lastError) setLastError(items.error);
  const isPicker = calls.pick !== null;
  const rows = isPicker ? chosen : (items.data ?? []);
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        chosen
          .filter((item) => !item.isFolder)
          .slice(0, MAX_ITEMS_PER_IMPORT)
          .map((item) => item.id),
      ),
  );
  const [schedule, setSchedule] = useState<ImportSchedule>("manual");
  const isFull = picked.size >= MAX_ITEMS_PER_IMPORT;

  const runImport = useMutation({
    mutationFn: (input: { ids: string[]; folderId?: string }) =>
      calls.import({ agentId, syncSchedule: schedule, ...input }),
    onSuccess: ({ results, skipped }) => {
      const queued = results.filter((r) => r.status === "queued").length;
      const failed = results.filter((r) => r.status === "failed").length;
      toast.add({
        title:
          failed > 0
            ? t("agents.sources.connectors.importPartial", { queued, failed })
            : t("agents.sources.connectors.importQueued", { count: queued }),
        // A large folder: the rest come with the next "Import folder".
        ...(skipped > 0 && {
          description: t("agents.sources.connectors.importMore", {
            count: skipped,
          }),
        }),
        type: failed > 0 || skipped > 0 ? "warning" : "success",
      });
      void queryClient.invalidateQueries({
        queryKey: sourcesKey(orgId, agentId),
      });
      onClose();
    },
    onError: (error) => toast.add({ title: t(errorKey(error)), type: "error" }),
  });

  const toggle = (id: string, isChecked: boolean) =>
    setPicked((current) => {
      const next = new Set(current);
      if (isChecked) next.add(id);
      else next.delete(id);
      return next;
    });

  const scheduleItems = IMPORT_SCHEDULES.map((value) => ({
    value,
    label: t(`agents.sources.schedule.${value}`),
  }));
  const close = (open: boolean) => {
    if (!open) onClose();
  };

  return (
    <Modal
      open
      dialog={{ onOpenChange: close }}
      drawer={{ onOpenChange: close }}
    >
      <ModalContent>
        <ModalHeader>
          <ModalTitle>{t(`${keyPrefix}.pickTitle`)}</ModalTitle>
          <ModalDescription>
            {t(`${keyPrefix}.pickDescription`)}
          </ModalDescription>
        </ModalHeader>
        {/* `min-w-0`: a long page name is cut, it does not widen the window. */}
        <ModalBody className="flex min-h-0 min-w-0 flex-col gap-4 max-md:overflow-y-auto">
          {!isPicker && neverLoaded(items) ? (
            <LoadErrorRow
              title={t("agents.sources.connectors.loadError")}
              fix={t(errorKey(lastError))}
              retryLabel={t("records.retry")}
              onRetry={() => items.refetch()}
            />
          ) : !isPicker && !items.data ? (
            <div className="flex flex-col gap-4 py-3" aria-hidden>
              <Bone className="h-4 w-3/5" />
              <Bone className="h-4 w-2/5" />
              <Bone className="h-4 w-1/2" />
            </div>
          ) : rows.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t(`${keyPrefix}.empty`)}
            </p>
          ) : (
            <>
              <ul
                className="-mx-2 flex max-h-80 flex-col overflow-y-auto"
                aria-label={t(`${keyPrefix}.pickTitle`)}
              >
                {rows.map((item) => (
                  <li
                    key={item.id}
                    className="hover:bg-secondary flex min-h-11 items-center justify-between gap-3 rounded-md px-2 text-sm md:min-h-10"
                  >
                    {item.isFolder ? (
                      <>
                        <span className="flex min-w-0 items-baseline gap-2">
                          <ItemName>{item.name}</ItemName>
                          <span className="text-muted-foreground shrink-0">
                            {t("agents.sources.connectors.folder")}
                          </span>
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={runImport.isPending}
                          onClick={() =>
                            runImport.mutate({ ids: [], folderId: item.id })
                          }
                        >
                          {t("agents.sources.connectors.importFolder")}
                        </Button>
                      </>
                    ) : (
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 self-stretch">
                        <Checkbox
                          checked={picked.has(item.id)}
                          disabled={!picked.has(item.id) && isFull}
                          onCheckedChange={(checked) =>
                            toggle(item.id, checked)
                          }
                        />
                        <ItemName>{item.name}</ItemName>
                      </label>
                    )}
                  </li>
                ))}
              </ul>
              {isFull ? (
                <p className="text-muted-foreground text-sm" role="status">
                  {t("agents.sources.connectors.limit", {
                    count: MAX_ITEMS_PER_IMPORT,
                  })}
                </p>
              ) : null}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={scheduleId}>
                  {t("agents.sources.schedule.label")}
                </Label>
                <Select
                  items={scheduleItems}
                  value={schedule}
                  onValueChange={(next) => next && setSchedule(next)}
                >
                  <SelectTrigger id={scheduleId}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="start">
                    {scheduleItems.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
        </ModalBody>
        <ModalFooter>
          <ModalClose
            render={
              <Button variant="outline">
                {t("agents.sources.delete.cancel")}
              </Button>
            }
          />
          <Button
            disabled={picked.size === 0 || runImport.isPending}
            onClick={() => runImport.mutate({ ids: [...picked] })}
          >
            {runImport.isPending ? (
              <Spinner aria-hidden />
            ) : (
              <Icons.Plus aria-hidden />
            )}
            {t("agents.sources.connectors.import", { count: picked.size })}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

function ItemName({ children }: { children: string }) {
  return (
    <span dir="auto" title={children} className="min-w-0 truncate">
      {children}
    </span>
  );
}
