"use client";

import { useRef, useState } from "react";

import { Trans, useTranslation } from "@workspace/i18n";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { FieldError } from "@workspace/ui-web/field";
import { Label } from "@workspace/ui-web/label";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

/** Asked before a person's first workspace (#1031). The form cannot be sent without it. */
export const AgreementCheckbox = ({ id }: { id: string }) => {
  const { t } = useTranslation("common");
  const [isMissing, setIsMissing] = useState(false);
  const boxRef = useRef<HTMLElement>(null);

  if (!CURRENT_AGREEMENT) return null;

  return (
    // Our own message: Firefox shows its bubble over the box, where it swallows
    // the next click.
    <div
      className="flex flex-col gap-2"
      onInvalidCapture={(event) => {
        event.preventDefault();
        setIsMissing(true);
        boxRef.current?.focus();
      }}
    >
      <div className="flex items-start gap-2">
        <Checkbox
          id={id}
          name="agreementVersion"
          value={CURRENT_AGREEMENT.version}
          required
          ref={boxRef}
          aria-invalid={isMissing}
          aria-describedby={isMissing ? `${id}-error` : undefined}
          onCheckedChange={() => setIsMissing(false)}
          className="mt-0.5"
        />
        <Label htmlFor={id} className="block leading-normal font-normal">
          <Trans
            i18nKey="agreement.accept"
            t={t}
            components={{
              agreement: (
                <TurboLink
                  href={pathsConfig.marketing.legal(CURRENT_AGREEMENT.slug)}
                  target="_blank"
                  className="underline underline-offset-4"
                />
              ),
            }}
          />
        </Label>
      </div>
      {isMissing && (
        <FieldError id={`${id}-error`}>{t("agreement.required")}</FieldError>
      )}
    </div>
  );
};
