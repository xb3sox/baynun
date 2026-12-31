import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { TurboLink } from "~/modules/common/turbo-link";

import { PrintButton } from "./print-button";

interface InvoiceFrameProps {
  readonly backHref: string;
  readonly backLabel: string;
  readonly printLabel: string;
  readonly children: React.ReactNode;
}

/** The desk the invoice lies on: on paper only the invoice itself is left. */
export const InvoiceFrame = ({
  backHref,
  backLabel,
  printLabel,
  children,
}: InvoiceFrameProps) => (
  <main className="bg-sidebar min-h-svh px-4 py-4 sm:py-8 print:bg-white print:p-0">
    <div className="mx-auto mb-4 flex w-full max-w-3xl flex-wrap items-center justify-between gap-2 print:hidden">
      <TurboLink
        href={backHref}
        className={buttonVariants({ variant: "ghost", className: "-ms-3.5" })}
      >
        <Icons.ArrowLeft aria-hidden className="rtl:-scale-x-100" />
        {backLabel}
      </TurboLink>
      <PrintButton label={printLabel} />
    </div>
    {children}
  </main>
);
