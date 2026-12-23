import * as z from "zod";

import { handle } from "@workspace/api/utils";
import { Badge } from "@workspace/ui-web/badge";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui-web/table";

import { api } from "~/lib/api/server";
import { getLocale, getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { SalesDemoForm } from "~/modules/admin/demo/sales-form";
import { CopyLinkButton } from "~/modules/marketing/demo/copy-link-button";
import { demoPath } from "~/modules/marketing/demo/links";

export const generateMetadata = getMetadata({
  title: "admin:demo.header.title",
  description: "admin:demo.header.description",
});

/** Same cap as the API's DEMO_SALES_BATCH_MAX. */
const SALES_BATCH_MAX = 20;

const CELL = "px-2 text-xs whitespace-normal break-words sm:px-4 sm:text-sm";

const demosSchema = z.object({
  demos: z.array(
    z.object({
      id: z.string(),
      token: z.string(),
      storeUrl: z.string(),
      domain: z.string(),
      origin: z.enum(["public", "sales"]),
      expiresAt: z.coerce.date(),
      firstChattedAt: z.coerce.date().nullable(),
      claimedAt: z.coerce.date().nullable(),
      createdAt: z.coerce.date(),
      hasAgent: z.boolean(),
    }),
  ),
});

type DemoRow = z.infer<typeof demosSchema>["demos"][number];

const statusOf = (demo: DemoRow, now: Date) => {
  if (demo.claimedAt) return "claimed";
  if (!demo.hasAgent || demo.expiresAt <= now) return "expired";
  return demo.firstChattedAt ? "chatted" : "new";
};

/** Sales mode (issue #580): demo agents for a list of stores, with links. */
export default async function DemoAgentsPage() {
  const [{ t, i18n }, locale] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    getLocale(),
  ]);
  const { demos } = await handle(api.admin.demo.$get, {
    schema: demosSchema,
  })();
  const now = new Date();
  const date = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    numberingSystem: "latn",
    calendar: "gregory",
  });

  return (
    <>
      <div>
        <h1 className="text-xl font-semibold">
          {t("admin:demo.header.title")}
        </h1>
        <p className="text-muted-foreground text-sm">
          {t("admin:demo.header.description")}
        </p>
      </div>

      <SalesDemoForm max={SALES_BATCH_MAX} />

      <div className="rounded-lg border" data-testid="demo-table">
        <Table className="table-fixed">
          <TableCaption className="mt-0 caption-top p-3 text-start font-medium">
            {t("admin:demo.tableCaption")}
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead className={`${CELL} w-1/3`}>
                {t("admin:demo.columns.store")}
              </TableHead>
              <TableHead className={CELL}>
                {t("admin:demo.columns.origin")}
              </TableHead>
              <TableHead className={CELL}>
                {t("admin:demo.columns.created")}
              </TableHead>
              <TableHead className={CELL}>
                {t("admin:demo.columns.status")}
              </TableHead>
              <TableHead className={CELL}>
                {t("admin:demo.columns.link")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {demos.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className={CELL}>
                  {t("admin:demo.empty")}
                </TableCell>
              </TableRow>
            )}
            {demos.map((demo) => {
              const status = statusOf(demo, now);
              return (
                <TableRow key={demo.id}>
                  <TableCell className={CELL} dir="ltr">
                    <bdi>{demo.domain}</bdi>
                  </TableCell>
                  <TableCell className={CELL}>
                    {t(`admin:demo.origin.${demo.origin}`)}
                  </TableCell>
                  <TableCell className={CELL}>
                    <time dateTime={demo.createdAt.toISOString()}>
                      {date.format(demo.createdAt)}
                    </time>
                    <span className="text-muted-foreground mt-1 block">
                      {t("admin:demo.expiry", {
                        date: date.format(demo.expiresAt),
                      })}
                    </span>
                  </TableCell>
                  <TableCell className={CELL}>
                    <Badge
                      variant={status === "claimed" ? "default" : "outline"}
                    >
                      {t(`admin:demo.status.${status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className={CELL}>
                    {status === "new" || status === "chatted" ? (
                      <CopyLinkButton
                        path={`/${locale}${demoPath(demo.token)}?utm_source=demo&utm_campaign=${demo.origin}`}
                        label={t("admin:demo.copy")}
                        copiedLabel={t("admin:demo.copiedFor", {
                          domain: demo.domain,
                        })}
                      />
                    ) : (
                      "-"
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
