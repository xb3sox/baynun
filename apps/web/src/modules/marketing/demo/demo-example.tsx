import Image from "next/image";

import { Trans } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { getTranslation } from "~/lib/i18n";

import flowers from "../../../assets/home/flowers-done.webp";
import styles from "./demo.module.css";

import type { StaticImageData } from "next/image";
import type { ReactNode } from "react";

interface ShopPictureProps {
  readonly image: StaticImageData;
  /** What the example on it shows. Without one the picture says nothing. */
  readonly label?: string;
  readonly children?: ReactNode;
}

/** A shop from the home page beside the title. */
export const ShopPicture = ({ image, label, children }: ShopPictureProps) => (
  <div className={styles.example}>
    <div
      {...(label && { role: "img", "aria-label": label })}
      className={styles.pic}
    >
      <Image src={image} alt="" loading="eager" unoptimized />
      {children}
    </div>
  </div>
);

interface ExampleChatProps {
  /** Whose question it is. */
  readonly tag: string;
  readonly ask: ReactNode;
  readonly reply: ReactNode;
  readonly source?: string;
  /** An Arabic chat, also on the English page. */
  readonly isArabic?: boolean;
}

/** A question and its answer on a `ShopPicture`, marked as an example. */
export const ExampleChat = async ({
  tag,
  ask,
  reply,
  source,
  isArabic,
}: ExampleChatProps) => {
  const { t } = await getTranslation({ ns: "marketing" });
  const said = (text: ReactNode) =>
    isArabic ? (
      <bdi lang="ar" dir="rtl">
        {text}
      </bdi>
    ) : (
      text
    );

  return (
    <>
      <span className={styles.tag}>{tag}</span>
      <span className={cn(styles.tag, styles.sample)}>
        {t("landing.example")}
      </span>
      <div className={styles.talk}>
        <p className={styles.ask}>{said(ask)}</p>
        <p className={styles.reply}>{said(reply)}</p>
        {source && <p className={styles.source}>{source}</p>}
      </div>
    </>
  );
};

/** What a demo agent does, on an example shop from the home page. */
export const DemoExample = async () => {
  const { t, i18n } = await getTranslation({ ns: "marketing" });

  return (
    <ShopPicture image={flowers} label={t("landing.hero.films.flowers.label")}>
      <ExampleChat
        tag={t("landing.hero.films.flowers.shop")}
        ask={t("landing.hero.films.flowers.ask")}
        reply={
          <Trans
            i18n={i18n}
            t={t}
            i18nKey="landing.hero.films.flowers.reply"
            components={{ turn: <br /> }}
          />
        }
        source={t("landing.hero.films.flowers.source")}
      />
    </ShopPicture>
  );
};
