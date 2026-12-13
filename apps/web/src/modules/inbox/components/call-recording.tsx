import { useTranslation } from "@workspace/i18n";

import type { InboxMessage } from "../lib/types";

type Attachment = NonNullable<InboxMessage["attachments"]>[number];

/** A call's recording (issue #529), played from its short-lived link. */
export function CallRecording({
  attachments,
}: {
  attachments: Attachment[] | undefined;
}) {
  const { t } = useTranslation("dashboard");
  const recordings = callRecordingsOf(attachments);
  if (recordings.length === 0) return null;
  return (
    <div className="my-1 flex flex-col items-center gap-1">
      {recordings.map((recording) => (
        // oxlint-disable-next-line jsx-a11y/media-has-caption -- the call's transcript is the thread itself
        <audio
          key={recording.id}
          controls
          preload="none"
          src={recording.downloadUrl}
          aria-label={t("inbox.voiceCall.recording")}
          className="h-9 w-full max-w-sm"
        >
          <a href={recording.downloadUrl}>{t("inbox.voiceCall.recording")}</a>
        </audio>
      ))}
    </div>
  );
}

/** The audio files a message carries. */
export function callRecordingsOf(
  attachments: Attachment[] | undefined,
): Attachment[] {
  return (attachments ?? []).filter(
    (attachment) =>
      attachment.mimeType.startsWith("audio/") && !!attachment.downloadUrl,
  );
}
