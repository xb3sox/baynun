import Image from "next/image";

import { cn } from "@workspace/ui";

import { BLOG_PREFIX } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { Mdx } from "~/modules/common/mdx";
import { TurboLink } from "~/modules/common/turbo-link";
import { PageBand, PageOpening } from "~/modules/marketing/layout/page";
import pageStyles from "~/modules/marketing/layout/page.module.css";
import reading from "~/modules/marketing/layout/reading.module.css";

import styles from "./blog.module.css";
import { PostMeta } from "./post-meta";
import { getCover } from "./posts";

import type { BlogPost } from "./posts";

interface PostProps {
  readonly post: BlogPost;
  /** The topic the reader came from. */
  readonly tag?: string;
  readonly locale: string;
}

/** One post: its title, then its topics beside the picture and the text. */
export const Post = async ({ post, tag, locale }: PostProps) => {
  const { t } = await getTranslation({ ns: "marketing", locale });
  const cover = getCover(post);

  return (
    <>
      <PageOpening title={post.title} line={post.description}>
        <PostMeta
          publishedAt={post.publishedAt}
          timeToRead={post.timeToRead}
          locale={locale}
          className={reading.meta}
        />
      </PageOpening>
      <PageBand className={reading.reading}>
        <div className={cn(reading.side, styles.topics)}>
          {post.tags.map((topic) => (
            <TurboLink
              key={topic}
              href={`${BLOG_PREFIX}?tag=${topic}`}
              className={styles.topic}
            >
              {t(`blog.tag.${topic}`)}
            </TurboLink>
          ))}
        </div>
        <div className={reading.main}>
          {cover && (
            <div className={cn(styles.pic, styles.cover)}>
              <Image
                alt=""
                fill
                loading="eager"
                sizes="(max-width: 999px) 100vw, 630px"
                src={cover}
              />
            </div>
          )}
          <Mdx mdx={post.mdx} className={reading.prose} />
          <div className={cn(reading.after, reading.acts)}>
            <TurboLink
              className={pageStyles.link}
              href={
                tag && post.tags.some((value) => value === tag)
                  ? `${BLOG_PREFIX}?tag=${encodeURIComponent(tag)}`
                  : BLOG_PREFIX
              }
            >
              {t("blog.back")}
            </TurboLink>
          </div>
        </div>
      </PageBand>
    </>
  );
};
