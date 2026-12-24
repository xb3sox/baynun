import { Trans } from "@workspace/i18n";
import { EvidenceWords } from "@workspace/ui-web/evidence-line";

import { getTranslation } from "~/lib/i18n";

import type { ReactElement } from "react";

/**
 * What the markup in landing copy draws: `<kept>` the words the product saved,
 * `<lead>` the same on the line above the last one, `<turn>` where a message
 * breaks on phones, `<phone>` a number that reads left to right.
 */
const COMPONENTS: Readonly<Record<string, ReactElement>> = {
  kept: <EvidenceWords>{null}</EvidenceWords>,
  lead: <EvidenceWords isLead>{null}</EvidenceWords>,
  turn: <br className="hidden max-md:inline" />,
  phone: <bdi dir="ltr" />,
};

/** The same copy where no line is drawn. */
export const PLAIN: Readonly<Record<string, ReactElement>> = { kept: <span /> };

type RichKey =
  | "landing.hero.title"
  | `landing.picture.rows.${"waiting" | "question" | "appointment" | "lead"}.message`
  | `landing.picture.rows.${"question" | "appointment" | "lead"}.record`
  | "landing.inbox.record"
  | "landing.answers.record"
  | `landing.steps.chat.${"details" | "person"}`
  | "landing.steps.record"
  | "landing.final.title";

/** A landing string with its markup drawn. */
export const Rich = async ({
  k,
  components,
}: {
  k: RichKey;
  components?: Readonly<Record<string, ReactElement>>;
}) => {
  const { t, i18n } = await getTranslation({ ns: "marketing" });
  return (
    <Trans
      i18n={i18n}
      t={t}
      i18nKey={k}
      components={{ ...COMPONENTS, ...components }}
    />
  );
};
