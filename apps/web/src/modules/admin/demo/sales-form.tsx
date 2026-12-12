"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import * as z from "zod";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { CopyLinkButton } from "~/modules/marketing/demo/copy-link-button";
import { demoClaimLinkPath } from "~/modules/marketing/demo/links";

const resultsSchema = z.object({
  results: z.array(
    z.object({
      url: z.string(),
      token: z.string().nullable(),
      claimToken: z.string().nullable(),
      invitedEmail: z.string().nullable(),
      error: z.string().nullable(),
    }),
  ),
});

type SalesResult = z.infer<typeof resultsSchema>["results"][number];

/**
 * Sales mode (issue #580): one store URL per line, optionally followed by
 * the store owner's email, one demo each. The claim links (or the email a
 * demo is bound to) show once, right after the batch: they are not stored.
 */
export function SalesDemoForm({ max }: { readonly max: number }) {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const router = useRouter();
  const [urls, setUrls] = useState("");
  const [created, setCreated] = useState<SalesResult[]>([]);
  const [isPending, startTransition] = useTransition();

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const list = urls
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, max);
    if (list.length === 0) return;
    startTransition(async () => {
      try {
        const { results } = await handle(api.admin.demo.$post, {
          schema: resultsSchema,
        })({
          json: { urls: list, locale: i18n.language === "en" ? "en" : "ar" },
        });
        const failed = results.filter((result) => result.error).length;
        setCreated(results.filter((result) => result.token));
        toast.add({
          title: t("admin:demo.form.done", {
            created: results.length - failed,
            failed,
          }),
          type: failed > 0 ? "error" : "success",
        });
        setUrls(
          results
            .filter((result) => result.error)
            .map((result) => result.url)
            .join("\n"),
        );
        router.refresh();
      } catch {
        toast.add({ title: t("common:error.general"), type: "error" });
      }
    });
  };

  const locale = i18n.language;

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <Field>
          <FieldLabel htmlFor="demo-sales-urls">
            {t("admin:demo.form.urls", { max })}
          </FieldLabel>
          <Textarea
            id="demo-sales-urls"
            dir="ltr"
            rows={5}
            value={urls}
            onChange={(event) => setUrls(event.target.value)}
            placeholder="mystore.com owner@mystore.com"
            disabled={isPending}
          />
        </Field>
        <Button
          type="submit"
          className="self-start"
          disabled={isPending || !urls.trim()}
        >
          {isPending ? <Spinner /> : <Icons.Bot aria-hidden />}
          {t("admin:demo.form.submit")}
        </Button>
      </form>
      {created.length > 0 && (
        <section
          aria-labelledby="demo-sales-claims"
          className="flex flex-col gap-2"
        >
          <h2 id="demo-sales-claims" className="font-semibold">
            {t("admin:demo.claims.title")}
          </h2>
          <p className="text-muted-foreground text-sm">
            {t("admin:demo.claims.description")}
          </p>
          <ul className="flex flex-col gap-2">
            {created.map((result) => (
              <li
                key={result.token}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span dir="ltr" className="text-sm">
                  {result.url}
                </span>
                {result.invitedEmail ? (
                  <span className="text-muted-foreground text-sm">
                    {t("admin:demo.claims.boundTo", {
                      email: result.invitedEmail,
                    })}
                  </span>
                ) : (
                  <CopyLinkButton
                    path={`/${locale}${demoClaimLinkPath(result.token ?? "", result.claimToken ?? "")}`}
                    label={t("admin:demo.claims.copy")}
                    copiedLabel={t("admin:demo.copied")}
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
