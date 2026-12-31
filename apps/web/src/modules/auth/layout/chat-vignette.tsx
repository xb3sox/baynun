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
      <div className="bg-card flex flex-col gap-3 rounded-xl border p-5">
        {/* The colours of the chat on a customer's screen. */}
        <Bubble align="end">
          <BubbleContent dir="auto" className="text-sm">
            {t("landing.answers.question")}
          </BubbleContent>
        </Bubble>
        <Bubble variant="secondary">
          <BubbleContent dir="auto" className="text-sm">
            {t("landing.answers.answer")}
          </BubbleContent>
        </Bubble>
        <SourcePill
          name={t("landing.answers.source")}
          size="sm"
          className="border-border"
        />
      </div>
      <figcaption className="text-muted-foreground text-center text-sm">
        {t("landing.example")}
      </figcaption>
    </figure>
  );
};
