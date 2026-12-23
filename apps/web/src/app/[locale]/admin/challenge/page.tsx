import { getChallengeRepliesResponseSchema } from "@workspace/api/schema";
import { handle } from "@workspace/api/utils";
import { numberLocale } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";
import { buttonVariants } from "@workspace/ui-web/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { pathsConfig } from "~/config/paths";
import { api } from "~/lib/api/server";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { ReviewForm } from "~/modules/admin/challenge/review-form";
import { TurboLink } from "~/modules/common/turbo-link";

export const generateMetadata = getMetadata({
  title: "admin:challenge.header.title",
  description: "admin:challenge.header.description",
});

// Wrapping cells keep the table inside a 390px screen.
const CELL =
  "px-2 align-top text-xs whitespace-normal break-words sm:px-4 sm:text-sm";

/**
 * Dialect challenge review (issue #583): the challenge agent's newest
 * replies, each with the question it answers; the owner tags the dialect,
 * marks wrong answers and records consent for the public scoreboard.
 */
export default async function ChallengeAdminPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { t, i18n } = await getTranslation({ ns: ["common", "admin"] });
  const isPublished = (await props.searchParams).published === "true";
  const data = await handle(api.admin.challenge.$get, {
    schema: getChallengeRepliesResponseSchema,
  })({ query: isPublished ? { published: "true" } : {} });
  const locale = numberLocale(i18n.language);
  const number = new Intl.NumberFormat(locale, { numberingSystem: "latn" });
  const time = new Intl.DateTimeFormat(locale, {
    numberingSystem: "latn",
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Riyadh",
  });

  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">{t("challenge.header.title")}</h1>
        <p className="text-muted-foreground text-sm">
          {t("challenge.description")}{" "}
          <TurboLink
            href={pathsConfig.marketing.challenge}
            className="text-primary font-medium underline underline-offset-4"
          >
            {pathsConfig.marketing.challenge}
          </TurboLink>
        </p>
      </div>

      <nav aria-label={t("challenge.filter")} className="flex flex-wrap gap-2">
        <FilterLink
          href={pathsConfig.admin.challenge.index}
          isActive={!isPublished}
          label={t("challenge.newest")}
        />
        <FilterLink
          href={`${pathsConfig.admin.challenge.index}?published=true`}
          isActive={isPublished}
          label={t("challenge.published")}
        />
      </nav>

      {data.configured ? (
        <div className="rounded-lg border">
          <Table className="table-fixed">
            <TableCaption className="mt-0 caption-top p-3 text-start font-medium">
              {t("challenge.tableCaption")}
              {data.replies.length && !isPublished ? (
                <span className="text-muted-foreground ms-2 font-normal">
                  {t("challenge.showing", {
                    count: number.format(data.replies.length),
                  })}
                </span>
              ) : null}
            </TableCaption>
            <TableHeader className="max-md:sr-only">
              <TableRow>
                <TableHead className={cn(CELL, "w-1/6")}>
                  {t("challenge.columns.time")}
                </TableHead>
                <TableHead className={cn(CELL, "w-1/4")}>
                  {t("challenge.columns.question")}
                </TableHead>
                <TableHead className={cn(CELL, "w-1/3")}>
                  {t("challenge.columns.reply")}
                </TableHead>
                <TableHead className={CELL}>
                  {t("challenge.columns.review")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.replies.length ? (
                data.replies.map((reply) => (
                  <TableRow
                    key={reply.id}
                    className="focus-within:bg-muted max-md:block max-md:py-4"
                  >
                    <TableCell
                      className={cn(
                        CELL,
                        "align-top max-md:block max-md:w-full",
                      )}
                    >
                      {time.format(new Date(reply.createdAt))}
                    </TableCell>
                    <TableCell
                      className={cn(
                        CELL,
                        "align-top max-md:block max-md:w-full",
                      )}
                      dir="auto"
                    >
                      <span className="text-muted-foreground block text-xs md:hidden">
                        {t("challenge.columns.question")}
                      </span>
                      {reply.question ?? "—"}
                    </TableCell>
                    <TableCell
                      className={cn(
                        CELL,
                        "align-top max-md:block max-md:w-full",
                      )}
                      dir="auto"
                    >
                      {reply.isRefusal ? (
                        <Badge variant="outline" className="mb-1">
                          {t("challenge.refusal")}
                        </Badge>
                      ) : null}
                      <span className="text-muted-foreground block text-xs md:hidden">
                        {t("challenge.columns.reply")}
                      </span>
                      <p className="whitespace-pre-wrap">{reply.reply}</p>
                    </TableCell>
                    <TableCell
                      className={cn(
                        CELL,
                        "align-top max-md:block max-md:w-full",
                      )}
                    >
                      <ReviewForm reply={reply} />
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className={CELL}>
                    {t("challenge.empty")}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-muted-foreground rounded-lg border p-4 text-sm">
          {t("challenge.notConfigured")}
        </p>
      )}
    </>
  );
}

function FilterLink({
  href,
  isActive,
  label,
}: {
  href: string;
  isActive: boolean;
  label: string;
}) {
  return (
    <TurboLink
      href={href}
      aria-current={isActive ? "page" : undefined}
      className={buttonVariants({
        variant: isActive ? "default" : "outline",
        size: "sm",
      })}
    >
      {label}
    </TurboLink>
  );
}
