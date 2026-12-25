import { SourcePill } from "@workspace/ui-web/source-pill";

import { getTranslation } from "~/lib/i18n";
import {
  AgentBubble,
  CustomerBubble,
  Sample,
} from "~/modules/marketing/home/primitives";
import { Rich } from "~/modules/marketing/home/rich";

/**
 * Product proof beside the sign-in form (lg+ only): the landing's headline
 * and one exchange from it, labelled as an example. Decorative: the layout
 * hides its panel from assistive tech, and it holds nothing focusable, so Tab
 * goes straight to the form.
 */
export const AuthChatVignette = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <figure
      data-testid="auth-chat-vignette"
      className="flex w-full max-w-md flex-col gap-3"
    >
      <p className="type-h2 mb-4 text-balance">
        <Rich
          k="landing.hero.title"
          components={{
            line: <span />,
            yours: <span className="text-primary" />,
          }}
        />
      </p>
      <CustomerBubble className="bg-background">
        {t("landing.answers.question")}
      </CustomerBubble>
      <AgentBubble>{t("landing.answers.answer")}</AgentBubble>
      <SourcePill name={t("landing.answers.source")} className="ms-auto" />
      <Sample as="figcaption" />
    </figure>
  );
};
