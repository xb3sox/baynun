import Image from "next/image";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { FileRow } from "@workspace/ui-web/file-row";

import { formatBytes } from "~/modules/agents/lib/knowledge";

import { useSteadyLink } from "../lib/use-steady-link";
import { AudioPlayer, callRecordingsOf, isAudio } from "./call-recording";

import type { MessageAttachment } from "../lib/types";

/** What was sent with a message: pictures, recordings and files. */
export function MessageAttachments({
  attachments,
  align,
  hidesImages = false,
}: {
  attachments: MessageAttachment[] | undefined;
  align: "start" | "end";
  /** The picture is already shown another way (a Telegram photo). */
  hidesImages?: boolean;
}) {
  const shown = (attachments ?? []).filter(
    (file) => !isAudio(file) && !(hidesImages && isImage(file)),
  );
  const recordings = callRecordingsOf(attachments);
  if (shown.length === 0 && recordings.length === 0) return null;
  return (
    <div
      className={cn(
        "flex w-full flex-wrap gap-2",
        align === "end" && "justify-end",
      )}
    >
      {shown.map((file) =>
        isImage(file) ? (
          <ImageAttachment key={file.id} file={file} />
        ) : (
          <FileAttachment key={file.id} file={file} />
        ),
      )}
      {recordings.map((recording) => (
        <AudioPlayer key={recording.id} recording={recording} />
      ))}
    </div>
  );
}

/**
 * A picture as a small one that opens in full. Always the same size, so the
 * thread does not jump when it loads.
 */
export function Thumbnail({
  src,
  href = src,
  alt,
  onError,
}: {
  src: string;
  href?: string;
  alt: string;
  onError?: () => void;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="focus-visible:outline-ring bg-muted block w-fit max-w-full overflow-hidden rounded-xl border outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
    >
      {/* The optimizer cannot reach these: one is behind the session cookie,
          the other has a short-lived link. They are served as they are. */}
      <Image
        src={src}
        alt={alt}
        width={240}
        height={180}
        unoptimized
        onError={onError}
        className="h-45 w-60 max-w-full object-cover"
      />
    </a>
  );
}

function ImageAttachment({ file }: { file: MessageAttachment }) {
  const { t } = useTranslation("dashboard");
  const { src, hasFailed, onError } = useSteadyLink(file.downloadUrl);
  if (hasFailed) return <FileAttachment file={file} />;
  return (
    <Thumbnail
      src={src}
      href={file.downloadUrl || src}
      alt={file.visionSummary || file.filename || t("inbox.attachment.image")}
      onError={onError}
    />
  );
}

function FileAttachment({ file }: { file: MessageAttachment }) {
  const { i18n } = useTranslation("dashboard");
  return (
    <FileRow
      name={file.filename}
      title={file.filename}
      detail={formatBytes(file.sizeBytes, i18n.language)}
      {...(file.downloadUrl
        ? {
            href: file.downloadUrl,
            target: "_blank",
            rel: "noopener noreferrer",
          }
        : {})}
    />
  );
}

function isImage({ mimeType }: { mimeType: string }): boolean {
  return mimeType.startsWith("image/");
}
