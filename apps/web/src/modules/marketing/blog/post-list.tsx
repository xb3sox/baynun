import Image from "next/image";

import { cn } from "@workspace/ui";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";
import reading from "~/modules/marketing/layout/reading.module.css";

import styles from "./blog.module.css";
import { PostMeta } from "./post-meta";
import { getCover } from "./posts";

import type { BlogPost } from "./posts";

interface PostListProps {
  readonly posts: readonly BlogPost[];
  /** Kept in each link, so the way back shows the same list. */
  readonly tag?: string;
  readonly locale: string;
}

/** Posts as rows, newest first; the whole row opens the post. */
export const PostList = ({ posts, tag, locale }: PostListProps) => (
  <ul className={reading.rows}>
    {posts.map((post, index) => {
      const cover = getCover(post);
      return (
        <li key={post.slug}>
          <TurboLink
            href={
              pathsConfig.marketing.blog.post(post.slug) +
              (tag ? `?tag=${encodeURIComponent(tag)}` : "")
            }
            className={cn(styles.post, cover && styles.pictured)}
          >
            <span>
              <b>{post.title}</b>
              <span className={styles.about}>{post.description}</span>
              <PostMeta
                publishedAt={post.publishedAt}
                timeToRead={post.timeToRead}
                locale={locale}
                className={styles.when}
              />
            </span>
            {cover && (
              <span className={styles.pic}>
                <Image
                  alt=""
                  fill
                  sizes="(max-width: 599px) 100vw, 260px"
                  loading={index ? "lazy" : "eager"}
                  src={cover}
                />
              </span>
            )}
          </TurboLink>
        </li>
      );
    })}
  </ul>
);
