"use client";

import { useState, useSyncExternalStore } from "react";

import { cn } from "@workspace/ui";

import styles from "./home.module.css";

interface Ask {
  readonly id: string;
  readonly question: string;
  readonly answer: React.ReactNode;
}

interface Tab {
  readonly label: string;
  /** The question this page answers. */
  readonly answers?: string;
}

interface CoffeeShopProps {
  readonly name: string;
  readonly tabs: readonly Tab[];
  readonly asks: readonly Ask[];
  /** The picture under the menu. */
  readonly picture: React.ReactNode;
  /** The chat window's top line and greeting. */
  readonly head: React.ReactNode;
  readonly hello: React.ReactNode;
}

const PHONE = "(max-width: 599px)";
const subscribe = (onChange: () => void) => {
  const query = matchMedia(PHONE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/**
 * The shop's page with the agent on it. Its menu lights up the page an answer
 * came from. On a phone the answers stay open, as in a real chat.
 */
export const CoffeeShop = ({
  name,
  tabs,
  asks,
  picture,
  head,
  hello,
}: CoffeeShopProps) => {
  const isPhone = useSyncExternalStore(
    subscribe,
    () => matchMedia(PHONE).matches,
    () => false,
  );
  /** In the order they were opened. */
  const [opened, setOpened] = useState<readonly string[]>(
    asks.slice(0, 1).map((ask) => ask.id),
  );
  const last = opened.at(-1);

  return (
    <>
      <p className={styles.top} aria-hidden>
        <b>{name}</b>
        {tabs.map((tab) => (
          <span
            key={tab.label}
            className={cn(
              styles.tab,
              tab.answers ? tab.answers === last && styles.from : styles.gear,
            )}
          >
            {tab.label}
          </span>
        ))}
        <svg
          viewBox="0 0 22 22"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          <path d="M4.500 7.500h13l1 11h-15ZM8 7.500a3 3 0 0 1 6 0" />
        </svg>
      </p>
      {picture}
      <div className={styles.win}>
        {head}
        <div className={styles.log}>
          {hello}
          {asks.map((ask, index) => (
            <details
              key={ask.id}
              name={isPhone ? undefined : "ask"}
              open={index === 0}
              onToggle={(event) => {
                const isOpen = event.currentTarget.open;
                setOpened((ids) => [
                  ...ids.filter((id) => id !== ask.id),
                  ...(isOpen ? [ask.id] : []),
                ]);
              }}
            >
              <summary>{ask.question}</summary>
              <div className={styles.answer}>{ask.answer}</div>
            </details>
          ))}
        </div>
      </div>
    </>
  );
};
