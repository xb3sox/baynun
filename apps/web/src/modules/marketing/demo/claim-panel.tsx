import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { getLocale, getTranslation } from "~/lib/i18n";
import { AgreementCheckbox } from "~/modules/agreement/agreement-checkbox";
import { TurboLink } from "~/modules/common/turbo-link";

import { claimDemoAction } from "./actions";
import { ClaimButton } from "./claim-button";
import { claimDescriptionKey } from "./claim-copy";
import { demoClaimPath, demoPath } from "./links";
import { NewDemoLink } from "./new-demo-link";
import { VerifyEmail } from "./verify-email";

export interface ClaimAccount {
  readonly email: string;
  readonly isVerified: boolean;
  /** Workspaces this person may move the agent into. */
  readonly targets: readonly { readonly id: string; readonly name: string }[];
  readonly asksAgreement: boolean;
}

interface ClaimPanelProps {
  readonly token: string;
  /** `?claim=`: why the last try did not work. */
  readonly problem?: string;
  readonly isInviteOnly: boolean;
  readonly account: ClaimAccount | null;
  readonly className?: string;
  /** Under it all: until when the link works, on a phone. */
  readonly children?: React.ReactNode;
}

const PROBLEMS = {
  failed: "demo.claim.failed",
  quota: "demo.claim.quota",
  forbidden: "demo.claim.forbidden",
  agreement: "demo.claim.agreement",
} as const;

const isProblem = (value: string | undefined): value is keyof typeof PROBLEMS =>
  value !== undefined && Object.hasOwn(PROBLEMS, value);

/** "Keep this agent": sign up, or move it into a workspace. */
export async function ClaimPanel({
  token,
  problem,
  isInviteOnly,
  account,
  className,
  children,
}: ClaimPanelProps) {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <aside
      id="demo-claim"
      aria-labelledby="demo-claim-title"
      className={className}
      data-testid="demo-claim"
    >
      <h2 id="demo-claim-title" className="font-semibold">
        {t("demo.claim.title")}
      </h2>
      <p className="text-muted-foreground mt-1.5 text-sm">
        {t(
          account
            ? "demo.claim.descriptionSignedIn"
            : claimDescriptionKey(isInviteOnly),
        )}
      </p>
      <div className="mt-5 flex flex-col gap-3">
        {isProblem(problem) && (
          <p role="alert" className="text-destructive text-sm">
            {t(PROBLEMS[problem])}
          </p>
        )}
        {problem === "forbidden" && <NewDemoLink />}
        {!account ? (
          <SignUpFirst token={token} />
        ) : !account.isVerified ? (
          <VerifyEmail email={account.email} callbackURL={demoPath(token)} />
        ) : (
          <MoveInto token={token} account={account} problem={problem} />
        )}
      </div>
      {children}
    </aside>
  );
}

const SignUpFirst = async ({ token }: { readonly token: string }) => {
  const { t } = await getTranslation({ ns: "marketing" });
  const loginPath = `${pathsConfig.auth.login}?${new URLSearchParams({
    redirectTo: demoPath(token),
  })}`;

  return (
    <div className="flex flex-col gap-1">
      <TurboLink href={demoClaimPath(token)} className={buttonVariants()}>
        {t("demo.claim.cta")}
      </TurboLink>
      <TurboLink
        href={loginPath}
        className={buttonVariants({ variant: "ghost" })}
      >
        {t("demo.claim.signIn")}
      </TurboLink>
    </div>
  );
};

const MoveInto = async ({
  token,
  account: { targets, asksAgreement },
  problem,
}: {
  readonly token: string;
  readonly account: ClaimAccount;
  readonly problem?: string;
}) => {
  const [{ t }, locale] = await Promise.all([
    getTranslation({ ns: "marketing" }),
    getLocale(),
  ]);
  // One filled button at most: the way that is most likely to work now.
  const likely =
    problem === "forbidden"
      ? null
      : targets.length === 0 || problem === "quota"
        ? "new"
        : targets.length === 1
          ? "own"
          : null;
  const demo = (
    <>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="locale" value={locale} />
    </>
  );

  return (
    <>
      {targets.length > 0 && (
        <form action={claimDemoAction} className="flex flex-col gap-2">
          {demo}
          {targets.map((target) => (
            <ClaimButton
              key={target.id}
              workspaceId={target.id}
              variant={likely === "own" ? "default" : "outline"}
            >
              {t("demo.claim.into", { name: target.name })}
            </ClaimButton>
          ))}
        </form>
      )}
      {/* Its own form: the agreement is only asked for a new workspace. */}
      <form action={claimDemoAction} className="flex flex-col gap-3">
        {demo}
        {asksAgreement && <AgreementCheckbox id="demo-claim-agreement" />}
        <ClaimButton variant={likely === "new" ? "default" : "outline"}>
          {t("demo.claim.newWorkspace")}
        </ClaimButton>
      </form>
    </>
  );
};
