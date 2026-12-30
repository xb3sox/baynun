import { Bubble, BubbleContent } from "@workspace/ui-web/bubble";
import { SourcePill } from "@workspace/ui-web/source-pill";

import { getTranslation } from "~/lib/i18n";

/**
 * One question and the agent's answer beside the sign-up card, labelled as an
 * example. Decorative: its panel is hidden from assistive tech, and it holds
 * nothing focusable, so Tab goes straight to the form.
 */
export const AuthChatVignette = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <figure
      data-testid="auth-chat-vignette"
      className="flex w-full flex-col gap-3"
    >
      <Bubble align="end" variant="outline">
        <BubbleContent dir="auto">
          {t("landing.answers.question")}
        </BubbleContent>
      </Bubble>
      <Bubble variant="ai">
        <BubbleContent dir="auto">{t("landing.answers.answer")}</BubbleContent>
      </Bubble>
      <SourcePill
        name={t("landing.answers.source")}
        size="sm"
        className="bg-card"
      />
      <figcaption className="text-muted-foreground mt-1 text-sm">
        {t("landing.example")}
      </figcaption>
    </figure>
  );
};
