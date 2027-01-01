import dayjs from "dayjs";
import duration from "dayjs/plugin/duration";

import { formatDate } from "@workspace/i18n";

import { getTranslation } from "~/lib/i18n";

dayjs.extend(duration);

interface PostMetaProps {
  readonly publishedAt: Date;
  /** Milliseconds. */
  readonly timeToRead?: number;
  readonly locale: string;
  readonly className?: string;
}

/** When a post came out and how long it takes to read. */
export const PostMeta = async ({
  publishedAt,
  timeToRead,
  locale,
  className,
}: PostMetaProps) => {
  const { t } = await getTranslation({ ns: "marketing", locale });

  return (
    <span className={className}>
      <time dateTime={publishedAt.toISOString()}>
        {formatDate(publishedAt, locale)}
      </time>
      {timeToRead !== undefined && (
        <>
          <span aria-hidden>·</span>
          <span>
            {t("blog.timeToRead", {
              time: Math.ceil(dayjs.duration(timeToRead).asMinutes()),
            })}
          </span>
        </>
      )}
    </span>
  );
};
