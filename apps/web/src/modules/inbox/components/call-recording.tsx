import { useTranslation } from "@workspace/i18n";

import { useSteadyLink } from "../lib/use-steady-link";

import type { MessageAttachment } from "../lib/types";

/** A call's recording (issue #529), played from its short-lived link. */
export function CallRecording({
  attachments,
}: {
  attachments: MessageAttachment[] | undefined;
}) {
  const recordings = callRecordingsOf(attachments);
  if (recordings.length === 0) return null;
  return (
    <div className="mt-2 flex flex-col items-center gap-2">
      {recordings.map((recording) => (
        <AudioPlayer key={recording.id} recording={recording} />
      ))}
    </div>
  );
}

export function AudioPlayer({ recording }: { recording: MessageAttachment }) {
  const { t } = useTranslation("dashboard");
  const { src, onError } = useSteadyLink(recording.downloadUrl);
  return (
    // oxlint-disable-next-line jsx-a11y/media-has-caption -- the call's transcript is the thread itself
    <audio
      controls
      preload="none"
      src={src}
      onError={onError}
      aria-label={t("inbox.voiceCall.recording")}
      className="h-10 w-full max-w-sm"
    >
      <a href={recording.downloadUrl}>{t("inbox.voiceCall.recording")}</a>
    </audio>
  );
}

/** The audio files a message carries. */
export function callRecordingsOf(
  attachments: MessageAttachment[] | undefined,
): MessageAttachment[] {
  return (attachments ?? []).filter(
    (attachment) => isAudio(attachment) && !!attachment.downloadUrl,
  );
}

export function isAudio({ mimeType }: { mimeType: string }): boolean {
  return mimeType.startsWith("audio/");
}
