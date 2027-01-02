import { getChallengeRepliesResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
import { SegmentedLink, SegmentedLinks } from "@workspace/ui-web/segmented";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

import { ReviewList } from "./review-list";

/**
 * Dialect challenge review (issue #583): the challenge agent's newest
 * replies, each with the question it answers; the owner tags the dialect,
 * marks wrong answers and records consent for the public scoreboard.
 */
export async function ChallengeView({ isPublished }: { isPublished: boolean }) {
  const [{ t }, data] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    handle(api.admin.challenge.$get, {
      schema: getChallengeRepliesResponseSchema,
    })({ query: isPublished ? { published: "true" } : {} }),
  ]);

  if (!data.configured) {
    return (
      <p className="bg-card w-full rounded-xl border p-4 text-sm">
        {t("admin:challenge.notConfigured")}
      </p>
    );
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <SegmentedLinks label={t("admin:challenge.filter")}>
        <SegmentedLink
          isCurrent={!isPublished}
          render={<TurboLink href={pathsConfig.admin.challenge.index} />}
        >
          {t("admin:challenge.newest")}
        </SegmentedLink>
        <SegmentedLink
          isCurrent={isPublished}
          render={
            <TurboLink
              href={`${pathsConfig.admin.challenge.index}?published=true`}
            />
          }
        >
          {t("admin:challenge.published")}
        </SegmentedLink>
      </SegmentedLinks>
      {data.replies.length === 0 ? (
        <EmptyState
          className="w-full"
          icon={<Icons.MessagesSquare />}
          title={t(
            isPublished
              ? "admin:challenge.emptyPublished"
              : "admin:challenge.empty",
          )}
        />
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            {t("admin:challenge.showing", { count: data.replies.length })}
          </p>
          <ReviewList replies={data.replies} />
        </>
      )}
    </div>
  );
}
