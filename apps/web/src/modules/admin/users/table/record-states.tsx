import { buttonVariants } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

const TEXT = {
  user: {
    title: "admin:users.user.notFound",
    back: "admin:users.user.backToList",
  },
  organization: {
    title: "admin:organizations.organization.notFound",
    back: "admin:organizations.organization.backToList",
  },
} as const;

/** A user or workspace that is gone, with the way back to its list. */
export async function RecordNotFound({
  kind,
  href,
}: {
  kind: keyof typeof TEXT;
  href: string;
}) {
  const { t } = await getTranslation({ ns: ["common", "admin"] });

  return (
    <EmptyState
      className="w-full"
      icon={<Icons.Search />}
      title={t(TEXT[kind].title)}
    >
      <TurboLink href={href} className={buttonVariants({ variant: "outline" })}>
        {t(TEXT[kind].back)}
      </TurboLink>
    </EmptyState>
  );
}
