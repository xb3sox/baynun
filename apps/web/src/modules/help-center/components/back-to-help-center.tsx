"use client";

import { useParams } from "next/navigation";

import { helpCenterPath } from "@workspace/shared/utils";
import { buttonVariants } from "@workspace/ui-web/button";

import { TurboLink } from "~/modules/common/turbo-link";
import { fromRouteParam } from "~/modules/help-center/lib/params";

/** A not-found page is given no params, so the business comes from the address. */
export const BackToHelpCenter = ({ label }: { readonly label: string }) => {
  const { slug } = useParams<{ slug: string }>();

  return (
    <TurboLink
      href={helpCenterPath(fromRouteParam(slug))}
      className={buttonVariants({ variant: "outline" })}
    >
      {label}
    </TurboLink>
  );
};
