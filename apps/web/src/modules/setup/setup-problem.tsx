"use client";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { useFormProblem } from "~/modules/auth/lib/form-problem";
import { TurboLink } from "~/modules/common/turbo-link";

import { useApiErrorText } from "../agents/hooks/use-api-error-text";
import { ApiError } from "../agents/lib/api-error";
import { errorCode } from "./create-workspace";

export const AGREEMENT_CHANGED = "organization:error.agreementChanged";

interface SetupProblemProps {
  readonly error: unknown;
  /** Set for the owner of an existing workspace, who can change the plan. */
  readonly plansHref?: string;
}

/** Why nothing was created, right above the button that tries again. */
export function SetupProblem({ error, plansHref }: SetupProblemProps) {
  const { t } = useTranslation(["dashboard", "common"]);
  const message = useProblemText(error);
  if (!message) return null;
  const action = actionFor(errorCode(error), plansHref);

  return (
    <Alert variant="destructive">
      <Icons.TriangleAlert />
      <AlertDescription className="flex flex-col items-start gap-2">
        <p>{message}</p>
        {action === "reload" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => window.location.reload()}
          >
            {t("setup.error.reload")}
          </Button>
        )}
        {action === "plans" && plansHref && (
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            render={<TurboLink href={plansHref} />}
          >
            {t("setup.error.plans")}
          </Button>
        )}
        {action === "workspaces" && (
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            render={<TurboLink href={pathsConfig.dashboard.user.index} />}
          >
            {t("user.home.heading")}
          </Button>
        )}
      </AlertDescription>
    </Alert>
  );
}

function actionFor(code: string | null, plansHref: string | undefined) {
  if (code === AGREEMENT_CHANGED) return "reload";
  if (code === "billing.agent_quota_exceeded" && plansHref) return "plans";
  if (code === "YOU_HAVE_REACHED_THE_MAXIMUM_NUMBER_OF_ORGANIZATIONS") {
    return "workspaces";
  }
  return null;
}

/** Three kinds of answer: the agents API, the auth client, no answer at all. */
function useProblemText(error: unknown): string | null {
  const { t } = useTranslation("common");
  const agentText = useApiErrorText();
  const formProblem = useFormProblem(error);
  if (!error) return null;
  if (error instanceof ApiError || error instanceof TypeError) {
    return agentText(error);
  }
  // Without a code it is a crash, whose text is not written for people.
  if (!errorCode(error)) return t("error.general");
  return formProblem?.message ?? agentText(error);
}
