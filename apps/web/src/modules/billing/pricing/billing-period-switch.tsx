"use client";

import { parseAsStringLiteral, useQueryState } from "nuqs";

import styles from "./pricing.module.css";

import type { Currency } from "@workspace/billing";
import type { ReactNode } from "react";

/** The billing period the pricing cards show. */
export const BillingPeriod = {
  MONTH: "month",
  YEAR: "year",
} as const;
export type BillingPeriod = (typeof BillingPeriod)[keyof typeof BillingPeriod];

interface BillingPeriodSwitchProps {
  readonly currency?:
    | {
        readonly current: Currency;
        readonly label: string;
        readonly names: Readonly<Record<Currency, string>>;
      }
    | undefined;
  /** Accessible name of the switch. */
  readonly label: string;
  readonly monthly: string;
  readonly yearly: string;
  /** The page's title, which the switches stand beside. */
  readonly head: ReactNode;
  /** Server-rendered plans: they read the period from `data-period`. */
  readonly children: ReactNode;
}

/**
 * Monthly / yearly switch for the plans. Both prices are rendered on
 * the server. A shallow URL update switches the visible prices immediately
 * and keeps the period when sharing a link or changing currency or locale.
 */
export const BillingPeriodSwitch = ({
  currency,
  label,
  monthly,
  yearly,
  head,
  children,
}: BillingPeriodSwitchProps) => {
  const [period, setPeriod] = useQueryState(
    "period",
    parseAsStringLiteral(Object.values(BillingPeriod)).withDefault(
      BillingPeriod.MONTH,
    ),
  );
  const options = [
    { value: BillingPeriod.MONTH, text: monthly },
    { value: BillingPeriod.YEAR, text: yearly },
  ] as const;

  return (
    <div data-period={period}>
      <div className={styles.top}>
        {head}
        <div className={styles.switches}>
          <div role="group" aria-label={label} className={styles.switch}>
            {options.map(({ value, text }) => (
              <button
                key={value}
                type="button"
                aria-pressed={period === value}
                onClick={() => void setPeriod(value)}
              >
                {text}
              </button>
            ))}
          </div>
          {currency && (
            <nav aria-label={currency.label} className={styles.switch}>
              {Object.entries(currency.names).map(([code, name]) => (
                <a
                  key={code}
                  href={`?currency=${code}${period === BillingPeriod.YEAR ? "&period=year" : ""}`}
                  aria-current={code === currency.current ? "true" : undefined}
                >
                  {name}
                </a>
              ))}
            </nav>
          )}
        </div>
      </div>
      {children}
    </div>
  );
};
