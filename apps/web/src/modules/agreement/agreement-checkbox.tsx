"use client";

import { useRef, useState } from "react";

import { Trans, useTranslation } from "@workspace/i18n";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";
import { cn } from "@workspace/ui";
import { buttonVariants } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { FieldError } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Label } from "@workspace/ui-web/label";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

/**
 * Asked before a person's first workspace (#1031). The form cannot be sent
 * without it. One line opens the text and the other only ticks: a thumb that
 * aims at the sentence never lands on a link.
 */
export const AgreementCheckbox = ({ id }: { id: string }) => {
  const { t } = useTranslation("common");
  const [isMissing, setIsMissing] = useState(false);
  const boxRef = useRef<HTMLElement>(null);

  if (!CURRENT_AGREEMENT) return null;

  return (
    // Our own message: Firefox shows its bubble over the box, where it swallows
    // the next click.
    <div
      className="flex flex-col items-start gap-1 max-md:gap-0 pointer-coarse:gap-0"
      onInvalidCapture={(event) => {
        event.preventDefault();
        setIsMissing(true);
        boxRef.current?.focus();
      }}
    >
      <TurboLink
        href={pathsConfig.marketing.legal(CURRENT_AGREEMENT.slug)}
        target="_blank"
        className={cn(
          buttonVariants({ variant: "link" }),
          "h-7 px-0 max-md:min-h-11 pointer-coarse:min-h-11",
        )}
      >
        {t("agreement.read")}
        <Icons.ArrowUpRight aria-hidden className="size-4 rtl:-scale-x-100" />
      </TurboLink>
      <div className="flex w-full items-start gap-2">
        <Checkbox
          id={id}
          name="agreementVersion"
          value={CURRENT_AGREEMENT.version}
          required
          ref={boxRef}
          aria-invalid={isMissing}
          aria-describedby={isMissing ? `${id}-error` : undefined}
          onCheckedChange={() => setIsMissing(false)}
          className="mt-0.5 max-md:mt-3 pointer-coarse:mt-3"
        />
        <Label
          htmlFor={id}
          className="block flex-1 leading-normal font-normal max-md:py-2.5 pointer-coarse:py-2.5"
        >
          <Trans
            i18nKey="agreement.accept"
            t={t}
            components={{ agreement: <span /> }}
          />
        </Label>
      </div>
      {isMissing && (
        <FieldError id={`${id}-error`}>{t("agreement.required")}</FieldError>
      )}
    </div>
  );
};
