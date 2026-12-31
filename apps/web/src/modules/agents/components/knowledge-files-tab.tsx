"use client";

import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { KNOWLEDGE_MAX_FILE_BYTES } from "@workspace/shared/constants";
import { cn } from "@workspace/ui";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Progress } from "@workspace/ui-web/progress";
import { Spinner } from "@workspace/ui-web/spinner";

import {
  formatBytes,
  KNOWLEDGE_FILE_ACCEPT,
  KNOWLEDGE_FILE_LABELS,
} from "../lib/knowledge";
import { summarize } from "../lib/upload-queue";
import { FORM, FormBar } from "./knowledge-form";

import type {
  RejectedFile,
  useKnowledgeUploads,
} from "../hooks/use-knowledge-uploads";
import type { UploadItem } from "../lib/upload-queue";

type Uploads = ReturnType<typeof useKnowledgeUploads>;

/** Files are accepted by drag and drop or by the picker; both feed one queue. */
export function KnowledgeFilesTab({
  uploads,
  onTest,
}: {
  uploads: Uploads;
  /** Offers "Test it" once the files are read. */
  onTest: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [rejected, setRejected] = useState<RejectedFile[]>([]);
  const { items } = uploads;
  const size = formatBytes(KNOWLEDGE_MAX_FILE_BYTES, i18n.language);

  const accept = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setRejected(uploads.addFiles(Array.from(list)));
  };

  // The live region only changes when the counts do, so a progress tick
  // does not make the screen reader speak.
  const summary = summarize(items);
  const announcement =
    items.length > 0 ? t("agents.sources.files.announce", summary) : "";

  return (
    <div className={FORM}>
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          accept(event.dataTransfer.files);
        }}
        className={cn(
          "hover:bg-secondary focus-visible:outline-ring border-input flex min-h-28 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-4 py-5 text-center text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 sm:min-h-36",
          dragging && "border-primary bg-primary/5",
        )}
      >
        <Icons.Upload
          aria-hidden
          className="text-muted-foreground mb-1 size-5"
        />
        <span className="font-medium">
          {/* Nobody drags a file on a phone. */}
          <span className="sm:hidden">{t("agents.sources.files.choose")}</span>
          <span className="max-sm:hidden">
            {t("agents.sources.files.drop")}
          </span>
        </span>
        <span className="text-muted-foreground text-[0.8125rem]">
          {t("agents.sources.files.hint", {
            types: KNOWLEDGE_FILE_LABELS.join(", "),
            size,
          })}
        </span>
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={KNOWLEDGE_FILE_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="knowledge-file-input"
        onChange={(event) => {
          accept(event.target.files);
          // Picking the same file again must fire a change event.
          event.target.value = "";
        }}
      />

      {rejected.length > 0 && (
        <div role="alert" className="text-destructive text-sm wrap-anywhere">
          <ul className="flex flex-col gap-1">
            {rejected.map((file, index) => (
              <li key={`${file.name}-${index}`}>
                <bdi>{file.name}</bdi>:{" "}
                {t(`agents.sources.files.rejected.${file.reason}`, {
                  size,
                  types: KNOWLEDGE_FILE_LABELS.join(", "),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {items.length > 0 && (
        <ul className="flex flex-col">
          {items.map((item) => (
            <UploadRow
              key={item.id}
              item={item}
              locale={i18n.language}
              uploads={uploads}
            />
          ))}
        </ul>
      )}
      {summary.ready > 0 && summary.active === 0 && (
        <FormBar>
          <Button onClick={onTest}>{t("agents.dock.testIt")}</Button>
          <Button variant="outline" onClick={uploads.clearFinished}>
            {t("agents.sources.files.clearFinished")}
          </Button>
        </FormBar>
      )}
    </div>
  );
}

function UploadRow({
  item,
  locale,
  uploads,
}: {
  item: UploadItem;
  locale: string;
  uploads: Uploads;
}) {
  const { t } = useTranslation("dashboard");
  const { stage } = item;
  const canCancel = stage === "queued" || stage === "uploading";
  const canRetry = stage === "failed" || stage === "canceled";

  return (
    <li className="flex flex-col gap-2 py-3 text-sm not-last:border-b">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className="flex shrink-0 self-start pt-0.5 [&_svg]:size-4"
        >
          {STAGE_ICONS[stage]}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <p dir="auto" title={item.name} className="w-fit max-w-full truncate">
            {item.name}
          </p>
          <p className="text-muted-foreground text-[0.8125rem] tabular-nums">
            {formatBytes(item.size, locale)}
            {" · "}
            {stage === "uploading"
              ? t("agents.sources.files.stage.uploading", {
                  percent: item.progress,
                })
              : t(`agents.sources.files.stage.${stage}`)}
          </p>
        </div>
        <div className="-me-2 flex shrink-0 items-center gap-1">
          {canCancel && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => uploads.cancel(item.id)}
            >
              {t("agents.sources.files.cancel")}
            </Button>
          )}
          {canRetry && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => uploads.retry(item.id)}
            >
              {t("agents.sources.files.retry")}
            </Button>
          )}
          {(canRetry || stage === "ready") && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("agents.sources.files.remove", { name: item.name })}
              onClick={() => uploads.remove(item.id)}
            >
              <Icons.X />
            </Button>
          )}
        </div>
      </div>
      {stage === "uploading" && (
        <Progress
          className="ms-7 w-auto"
          value={item.progress}
          aria-label={t("agents.sources.files.progressLabel", {
            name: item.name,
          })}
        />
      )}
      {/* The line above says that it failed; this one says why. */}
      {stage === "failed" && item.error && (
        <p className="text-destructive ms-7 text-[0.8125rem] wrap-anywhere">
          <bdi>{item.error.detail ?? item.error.summary}</bdi>
        </p>
      )}
    </li>
  );
}

const STAGE_ICONS: Record<UploadItem["stage"], React.ReactNode> = {
  queued: <Icons.Circle className="text-muted-foreground" />,
  uploading: <Spinner className="text-primary" />,
  processing: <Spinner className="text-primary" />,
  ready: <Icons.CircleCheck className="text-success" />,
  failed: <Icons.CircleX className="text-destructive" />,
  canceled: <Icons.Ban className="text-muted-foreground" />,
};
