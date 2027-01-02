"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Alert, AlertDescription, AlertTitle } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { useReasonText } from "../hooks/use-reason-text";
import { ApiError } from "../lib/api-error";
import { failureReasonKey } from "../lib/knowledge";

/** A knowledge form. In a sheet on a phone it takes all the height there is. */
export const FORM =
  "flex flex-col gap-4 in-data-[slot=sheet-body]:max-sm:flex-1";

/**
 * The bar with a form's button. In a sheet on a phone it is always at the
 * bottom, where the thumb is, and the form scrolls behind it; the first setup
 * has no such bar.
 */
export function FormBar({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "flex flex-wrap gap-2 max-sm:*:flex-1",
        // `-2` takes back the padding under the sheet's own content.
        "in-data-[slot=sheet-body]:max-sm:bg-background in-data-[slot=sheet-body]:max-sm:sticky in-data-[slot=sheet-body]:max-sm:-bottom-2 in-data-[slot=sheet-body]:max-sm:z-1 in-data-[slot=sheet-body]:max-sm:-mx-4 in-data-[slot=sheet-body]:max-sm:mt-auto in-data-[slot=sheet-body]:max-sm:-mb-2 in-data-[slot=sheet-body]:max-sm:border-t in-data-[slot=sheet-body]:max-sm:p-4",
      )}
    >
      {children}
    </div>
  );
}

/** The one button that saves the form. */
export function FormSubmit({
  isPending,
  children,
}: {
  isPending: boolean;
  children: React.ReactNode;
}) {
  return (
    <FormBar>
      <Button type="submit" disabled={isPending}>
        {isPending ? <Spinner aria-hidden /> : null}
        {children}
      </Button>
    </FormBar>
  );
}

/** What went wrong with the save, above the button that tries again. */
export function FormFailure({
  title,
  error,
}: {
  title: string;
  error: unknown;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const reasonText = useReasonText();
  const description = () => {
    if (!(error instanceof ApiError && error.status === 422)) {
      return errorText(error);
    }
    // The shared reason speaks of a scan; what is typed here never is one.
    return failureReasonKey(error.message) === "noText"
      ? t("agents.sources.text.noWords")
      : reasonText(error.message);
  };
  return (
    <Alert variant="destructive">
      <Icons.TriangleAlert />
      <AlertTitle className="line-clamp-none">{title}</AlertTitle>
      <AlertDescription>
        <bdi>{description()}</bdi>
      </AlertDescription>
    </Alert>
  );
}

/**
 * "Text added", with "Test it" on the agent's own pages: the next thing
 * anybody wants to know is how the agent answers now.
 */
export function useAddedToast(onTest: (() => void) | undefined) {
  const { t } = useTranslation("dashboard");
  return (title: string) =>
    toast.add({
      title,
      type: "success",
      ...(onTest && {
        actionProps: { children: t("agents.dock.testIt"), onClick: onTest },
      }),
    });
}
