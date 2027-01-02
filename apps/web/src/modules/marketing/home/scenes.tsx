import Image from "next/image";

import { cn } from "@workspace/ui";

import { getTranslation } from "~/lib/i18n";
import site from "~/modules/marketing/layout/site.module.css";

import abayaDone from "../../../assets/home/abaya-done.webp";
import coffeeShop from "../../../assets/home/coffee-shop.webp";
import faceAbaya from "../../../assets/home/face-abaya.webp";
import faceCoffee from "../../../assets/home/face-coffee.webp";
import flowersDone from "../../../assets/home/flowers-done.webp";
import salonDone from "../../../assets/home/salon-done.webp";
import { CoffeeShop } from "./coffee-shop";
import styles from "./home.module.css";
import { Rich } from "./rich";
import { Scene } from "./scene";
import { at, Talk } from "./talk";

import type { StaticImageData } from "next/image";

/** The top line of a chat window. */
const WindowHead = async ({
  face,
  shop,
}: {
  face: StaticImageData;
  shop: string;
}) => {
  const { t } = await getTranslation({ ns: "marketing" });
  return (
    <p className={styles.hd}>
      <Image src={face} alt="" unoptimized />
      <b>{shop}</b>
      <span>{t("landing.answers.agent")}</span>
    </p>
  );
};

const LATE = cn(styles.bub, styles.it, styles.late);

/** Coffee: the answers come from the shop's own pages. Try the questions. */
export const Answers = async () => {
  const { t } = await getTranslation({ ns: "marketing" });
  return (
    <section id="how" aria-labelledby="how-title" className={styles.section}>
      <div className={site.frame}>
        <div className={styles.head}>
          <h2 id="how-title">{t("landing.answers.title")}</h2>
          <p className={styles.say}>{t("landing.answers.body")}</p>
        </div>
        <Scene className={styles.shop}>
          <CoffeeShop
            name={t("landing.hero.films.coffee.shop")}
            tabs={[
              { label: t("landing.answers.tabs.coffee"), answers: "filter" },
              { label: t("landing.answers.tabs.gear") },
              {
                label: t("landing.answers.tabs.delivery"),
                answers: "delivery",
              },
            ]}
            picture={
              <Image
                src={coffeeShop}
                alt={t("landing.answers.alt")}
                unoptimized
              />
            }
            head={
              <WindowHead
                face={faceCoffee}
                shop={t("landing.hero.films.coffee.shop")}
              />
            }
            hello={
              <p className={cn(styles.bub, styles.it)}>
                {t("landing.answers.hello")}
              </p>
            }
            asks={[
              {
                id: "filter",
                question: t("landing.answers.filter.ask"),
                answer: (
                  <>
                    <p className={LATE} style={at(0)}>
                      <span>
                        <Rich k="landing.answers.filter.reply" />
                      </span>
                    </p>
                    <p className={cn(styles.src, styles.late)} style={at(0.7)}>
                      {t("landing.answers.filter.source")}
                    </p>
                  </>
                ),
              },
              {
                id: "delivery",
                question: t("landing.hero.films.coffee.ask"),
                answer: (
                  <>
                    <p className={LATE} style={at(0)}>
                      <span>
                        <Rich k="landing.hero.films.coffee.reply" />
                      </span>
                    </p>
                    <p className={cn(styles.src, styles.late)} style={at(0.7)}>
                      {t("landing.hero.films.coffee.source")}
                    </p>
                  </>
                ),
              },
              {
                id: "open",
                question: t("landing.answers.open.ask"),
                answer: (
                  <>
                    <p className={LATE} style={at(0)}>
                      <span>
                        <Rich k="landing.answers.open.reply" />
                      </span>
                    </p>
                    <p className={cn(styles.by, styles.late)} style={at(0.7)}>
                      {t("landing.answers.open.note")}
                    </p>
                  </>
                ),
              },
            ]}
          />
        </Scene>
      </div>
    </section>
  );
};

/** Flowers: a question without an answer, and the next customer who gets it. */
export const Gaps = async () => {
  const { t } = await getTranslation({ ns: "marketing" });
  return (
    <section aria-labelledby="gaps-title" className={styles.section}>
      <div className={site.frame}>
        <div className={styles.head}>
          <h2 id="gaps-title">
            <Rich k="landing.gaps.title" />
          </h2>
          <p className={styles.say}>{t("landing.gaps.body")}</p>
        </div>
        <Scene className={styles.teach}>
          <div className={styles.note}>
            <div>
              <small>{t("landing.gaps.kind")}</small>
              <p className={styles.big}>{t("landing.gaps.question")}</p>
            </div>
            <div>
              <small>{t("landing.gaps.answerLabel")}</small>
              <p className={cn(styles.big, styles.own)}>
                {t("landing.gaps.answer")}
              </p>
            </div>
          </div>
          <div className={styles.pic}>
            <Image src={flowersDone} alt={t("landing.gaps.alt")} unoptimized />
            <div className={styles.over}>
              <p className={styles.chip}>{t("landing.gaps.next")}</p>
              <Talk film="flowers" />
            </div>
          </div>
        </Scene>
      </div>
    </section>
  );
};

/** Salon: the agent takes the request, the team confirms the time. */
export const Booking = async () => {
  const { t } = await getTranslation({ ns: "marketing" });
  return (
    <section aria-labelledby="booking-title" className={styles.section}>
      <div className={cn(site.frame, styles.book)}>
        <div className={styles.head}>
          <h2 id="booking-title">{t("landing.booking.title")}</h2>
          <p className={styles.say}>{t("landing.booking.body")}</p>
        </div>
        <Scene className={styles.pic}>
          <Image src={salonDone} alt={t("landing.booking.alt")} unoptimized />
          <p className={styles.tag}>{t("landing.hero.films.salon.shop")}</p>
          <div className={styles.over}>
            <Talk film="salon" />
            <p
              className={cn(styles.bub, styles.us, styles.late)}
              style={at(2.1)}
            >
              <small>{t("landing.booking.team")}</small>{" "}
              {t("landing.booking.confirmed")}
            </p>
          </div>
        </Scene>
      </div>
    </section>
  );
};

/** Abaya: the customer asks for a person, and somebody takes over. */
export const TakeOver = async () => {
  const { t } = await getTranslation({ ns: "marketing" });
  return (
    <section aria-labelledby="steps-title" className={styles.section}>
      <div className={site.frame}>
        <div className={styles.head}>
          <h2 id="steps-title">
            <Rich k="landing.steps.title" />
          </h2>
          <p className={styles.say}>{t("landing.steps.body")}</p>
        </div>
        <Scene className={styles.hand}>
          <div className={styles.pic}>
            <Image src={abayaDone} alt={t("landing.steps.alt")} unoptimized />
          </div>
          <div className={styles.win}>
            <WindowHead
              face={faceAbaya}
              shop={t("landing.hero.films.abaya.shop")}
            />
            <div className={styles.log}>
              <p className={cn(styles.bub, styles.cu)}>
                {t("landing.steps.talk.ask")}
              </p>
              <p className={cn(styles.bub, styles.it)}>
                <Rich k="landing.steps.talk.details" />
              </p>
              <p className={cn(styles.bub, styles.cu)}>
                <Rich k="landing.steps.talk.person" />
              </p>
              <p className={cn(styles.sys, styles.late)} style={at(0.2)}>
                {t("landing.steps.talk.stopped")}
              </p>
              <p
                className={cn(styles.bub, styles.us, styles.late)}
                style={at(0.8)}
              >
                <Rich k="landing.steps.talk.team" />
              </p>
            </div>
          </div>
        </Scene>
      </div>
    </section>
  );
};
