"use client";

import { useTranslation } from "@workspace/i18n";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { Bone, HeaderSkeleton } from "~/modules/common/states/skeletons";
import { LoadingStatus } from "~/modules/organization/members/loading-status";
import { TextBone } from "~/modules/organization/settings/section-tabs";

const METERS = ["w-36", "w-40", "w-16", "w-20"] as const;

const INCLUDES = ["w-48", "w-36", "w-32", "w-40", "w-52", "w-44"] as const;

/** Billing while it loads: what you have, what you used, the two plans. */
export function BillingLoading({
  hasHeader = false,
  hasPlans = true,
}: {
  /** The page's own title is not there yet either. */
  readonly hasHeader?: boolean;
  /** Members only read billing: they see no plans. */
  readonly hasPlans?: boolean;
}) {
  const { t } = useTranslation("billing");
  return (
    <LoadingStatus>
      {hasHeader ? <HeaderSkeleton /> : null}
      <div aria-hidden className="flex w-full min-w-0 flex-col gap-6 text-sm">
        <SettingsCard>
          <SettingsCardHeader>
            <Line className="w-52" />
            <Line className="w-80" />
          </SettingsCardHeader>
          <SettingsCardContent>
            <Line className="w-56" />
          </SettingsCardContent>
        </SettingsCard>
        <SettingsCard>
          <SettingsCardHeader>
            <SettingsCardTitle className="font-semibold">
              <TextBone>{t("settings.usage.title")}</TextBone>
            </SettingsCardTitle>
            <Line className="w-full max-w-prose" />
            <Line className="w-3/5" />
          </SettingsCardHeader>
          <SettingsCardContent className="flex flex-col gap-6">
            <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
              {METERS.map((width) => (
                <div key={width} className="flex flex-col gap-2">
                  <div className="flex h-lh items-center justify-between gap-4">
                    <Bone className={`h-3.5 rounded-full ${width}`} />
                    <Bone className="h-3.5 w-16 rounded-full" />
                  </div>
                  <Bone className="h-1.5 rounded-full" />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between">
              <Line className="w-40" />
              <Line className="w-4" />
            </div>
          </SettingsCardContent>
        </SettingsCard>
        {hasPlans ? (
          <SettingsCard>
            <SettingsCardHeader>
              <SettingsCardTitle className="font-semibold">
                <TextBone>{t("settings.plans.title")}</TextBone>
              </SettingsCardTitle>
              <Line className="w-full max-w-prose" />
              <Line className="w-2/5" />
            </SettingsCardHeader>
            <SettingsCardContent className="flex flex-col gap-4">
              <div className="flex gap-2 max-sm:flex-col">
                <Bone className="h-9 rounded-lg max-md:h-11 sm:w-64" />
                <Bone className="h-9 rounded-lg max-md:h-11 sm:w-32" />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                {["starter", "growth"].map((plan) => (
                  <div
                    key={plan}
                    className="bg-card flex flex-col gap-4 rounded-xl border p-5"
                  >
                    <Line className="w-20" />
                    <Bone className="h-5 w-44 rounded-full" />
                    <Line className="w-32" />
                    <Bone className="h-9 rounded-md max-md:h-11" />
                    <div className="flex flex-col gap-2">
                      {INCLUDES.map((width) => (
                        <Line key={width} className={width} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </SettingsCardContent>
          </SettingsCard>
        ) : null}
      </div>
    </LoadingStatus>
  );
}

function Line({ className }: { readonly className: string }) {
  return (
    <div className="flex h-lh min-w-0 items-center">
      <Bone className={`h-3 max-w-full rounded-full ${className}`} />
    </div>
  );
}
