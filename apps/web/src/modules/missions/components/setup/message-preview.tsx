"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Bubble, BubbleContent } from "@workspace/ui-web/bubble";

import { placeOf, templateParts } from "../../lib/template-text";

/** The template as it lands in the customer's chat, its values marked. */
export function MessagePreview({
  body,
  values,
}: {
  body: string;
  values: readonly string[];
}) {
  const { t } = useTranslation("dashboard");
  return (
    <section
      aria-label={t("missions.steps.preview")}
      className="flex min-w-0 flex-col gap-2"
    >
      <p aria-hidden className="text-sm font-medium">
        {t("missions.steps.preview")}
      </p>
      <div className="bg-muted/60 flex flex-col rounded-xl p-4">
        <SentMessage
          text={templateParts(body, values).map((part, index) =>
            part.kind === "text" ? (
              part.text
            ) : (
              <bdi
                key={index}
                className={cn(
                  "bg-primary/10 -mx-0.5 rounded-sm box-decoration-clone px-1",
                  !part.isFilled && "text-muted-foreground",
                )}
              >
                {part.isFilled
                  ? part.text
                  : placeOf(body, part.number)
                    ? "…"
                    : t("inbox.template.variable", { n: part.number })}
              </bdi>
            ),
          )}
        />
      </div>
    </section>
  );
}

export function SentMessage({ text }: { text: React.ReactNode }) {
  return (
    <Bubble variant="outline" className="max-w-full">
      <BubbleContent
        dir="auto"
        className="max-h-80 overflow-y-auto whitespace-pre-wrap"
      >
        {text}
      </BubbleContent>
    </Bubble>
  );
}
