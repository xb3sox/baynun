import { redirect } from "next/navigation";

import { getOwnWaitlistStoreUrl } from "@workspace/api/waitlist";
import { hasAcceptedAgreement } from "@workspace/auth/server";
import { localizeHref } from "@workspace/i18n";

import { getSession } from "~/lib/auth/server";
import { getLocale } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { GuestNotice, VerifyNotice } from "~/modules/setup/account-needed";
import { FirstRun } from "~/modules/setup/first-run";
import { landing } from "~/modules/setup/landing";
import { getLandingFacts } from "~/modules/setup/landing-facts";
import { SetupFrame } from "~/modules/setup/setup-frame";

export const generateMetadata = getMetadata({
  title: "dashboard:agents.create.title",
  description: "dashboard:agents.create.subtitle",
});

/** Where everybody lands after signing in; `landing` holds the rules. */
export default async function SetupPage() {
  const [session, facts] = await Promise.all([getSession(), getLandingFacts()]);
  const target = landing(facts);
  if ("redirectTo" in target) {
    return redirect(localizeHref(target.redirectTo, await getLocale()));
  }
  if (!session) return null;

  const { id, name, email } = session.user;
  const user = { id, name, email };

  if (target.screen === "start") {
    const [hasAccepted, knownSite] = await Promise.all([
      hasAcceptedAgreement(id).catch(() => false),
      getOwnWaitlistStoreUrl(session.user).catch(() => null),
    ]);
    return (
      <FirstRun
        user={user}
        workspace={null}
        hasAcceptedAgreement={hasAccepted}
        knownSite={knownSite}
      />
    );
  }

  return (
    <SetupFrame user={user} className="items-center pt-8 md:pt-16">
      {target.screen === "guest" ? (
        <GuestNotice />
      ) : (
        <VerifyNotice email={email} />
      )}
    </SetupFrame>
  );
}
