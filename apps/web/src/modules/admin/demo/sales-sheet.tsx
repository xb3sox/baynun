"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import * as z from "zod";

import { handle } from "@workspace/api/utils";
import { useTranslation } from "@workspace/i18n";
import { generateId } from "@workspace/shared/utils";
import { Button } from "@workspace/ui-web/button";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { LeaveGuard } from "~/modules/common/forms/leave-guard";
import { demoClaimLinkPath } from "~/modules/marketing/demo/links";

import { CopyButton } from "./copy-button";

const resultsSchema = z.object({
  results: z.array(
    z.object({
      line: z.string(),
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
 * demo is bound to) show once, right after the batch: they are not stored,
 * so closing before each one is copied asks first.
 */
export function SalesSheet({ max }: { readonly max: number }) {
  const { t, i18n } = useTranslation(["common", "admin"]);
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const [urls, setUrls] = useState("");
  const [created, setCreated] = useState<SalesResult[]>([]);
  const [copied, setCopied] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  // Kept until an answer arrives: the same list sent again after a lost one
  // brings back the demos already built, with their links.
  const batchId = useRef<string | null>(null);

  const uncopied = created.filter(
    (result) => !result.invitedEmail && !copied.has(result.token ?? ""),
  ).length;

  const close = () => {
    // The table catches up now: refreshing while the links are on screen
    // risks losing them.
    router.refresh();
    setIsOpen(false);
    setCreated([]);
    setCopied(new Set());
    setError(null);
  };

  const handleOpenChange = (open: boolean) => {
    if (open) return setIsOpen(true);
    // The links would be lost if the batch were left behind mid-way.
    if (isPending) return;
    if (uncopied > 0) return setIsAsking(true);
    close();
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const list = urls
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, max);
    if (list.length === 0) return;
    setError(null);
    batchId.current ??= generateId();
    const batch = batchId.current;
    startTransition(async () => {
      try {
        const { results } = await handle(api.admin.demo.$post, {
          schema: resultsSchema,
        })({
          json: {
            urls: list,
            locale: i18n.language === "en" ? "en" : "ar",
            batchId: batch,
          },
        });
        batchId.current = null;
        const failed = results.filter((result) => result.error).length;
        // Earlier links stay: they cannot be shown again.
        setCreated((before) => [
          ...before,
          ...results.filter((result) => result.token),
        ]);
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
            // With its email: without it anyone with the link could claim.
            .map((result) => result.line)
            .join("\n"),
        );
      } catch {
        setError(t("common:error.general"));
      }
    });
  };

  return (
    <>
      <Sheet open={isOpen} onOpenChange={handleOpenChange}>
        <SheetTrigger render={<Button />}>
          <Icons.Plus aria-hidden />
          {t("admin:demo.new")}
        </SheetTrigger>
        <SheetContent size="md">
          <SheetHeader>
            <SheetTitle className="text-lg font-semibold">
              {t("admin:demo.new")}
            </SheetTitle>
          </SheetHeader>
          <form
            onSubmit={handleSubmit}
            className="flex min-h-0 flex-1 flex-col"
          >
            <SheetBody>
              {created.length > 0 && (
                <section
                  aria-labelledby="demo-sales-claims"
                  className="flex flex-col gap-2"
                >
                  <h3 id="demo-sales-claims" className="font-semibold">
                    {t("admin:demo.claims.title")}
                  </h3>
                  <p className="text-muted-foreground">
                    {t("admin:demo.claims.description")}
                  </p>
                  <ul className="divide-border divide-y">
                    {created.map((result) => (
                      <li
                        key={result.token}
                        className="flex min-h-12 flex-wrap items-center justify-between gap-2 py-2"
                      >
                        <bdi dir="ltr" className="min-w-0 wrap-anywhere">
                          {result.url}
                        </bdi>
                        {result.invitedEmail ? (
                          <span className="text-muted-foreground">
                            {t("admin:demo.claims.boundTo", {
                              email: `\u2066${result.invitedEmail}\u2069`,
                            })}
                          </span>
                        ) : (
                          <CopyButton
                            path={`/${i18n.language}${demoClaimLinkPath(result.token ?? "", result.claimToken ?? "")}`}
                            label={t("admin:demo.claims.copy")}
                            name={result.url}
                            onCopied={() =>
                              setCopied((before) =>
                                new Set(before).add(result.token ?? ""),
                              )
                            }
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <Field>
                <FieldLabel htmlFor="demo-sales-urls">
                  {t("admin:demo.form.label")}
                </FieldLabel>
                <Textarea
                  id="demo-sales-urls"
                  dir="ltr"
                  rows={6}
                  value={urls}
                  onChange={(event) => setUrls(event.target.value)}
                  placeholder={"mystore.com owner@mystore.com\nmystore.sa"}
                  disabled={isPending}
                  aria-describedby="demo-sales-help"
                />
                <FieldDescription id="demo-sales-help">
                  {t("admin:demo.form.help", { max })}
                </FieldDescription>
              </Field>
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
            </SheetBody>
            <SheetFooter>
              <Button type="submit" disabled={isPending || !urls.trim()}>
                {isPending ? <Spinner /> : null}
                {t("admin:demo.form.submit")}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("admin:demo.claims.closeTitle")}
        description={t("admin:demo.claims.closeDescription")}
        confirmLabel={t("admin:demo.claims.close")}
        cancelLabel={t("admin:demo.claims.keep")}
        destructive
        onConfirm={close}
      />
      <LeaveGuard isDirty={uncopied > 0} />
    </>
  );
}
