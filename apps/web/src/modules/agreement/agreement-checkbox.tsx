"use client";

import { Trans, useTranslation } from "@workspace/i18n";
import { CURRENT_AGREEMENT } from "@workspace/shared/constants";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Label } from "@workspace/ui-web/label";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

/** Asked before a person's first workspace (#1031). The form cannot be sent without it. */
export const AgreementCheckbox = ({ id }: { id: string }) => {
  const { t } = useTranslation("common");

  if (!CURRENT_AGREEMENT) return null;

  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        name="agreementVersion"
        value={CURRENT_AGREEMENT.version}
        required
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
  );
};
