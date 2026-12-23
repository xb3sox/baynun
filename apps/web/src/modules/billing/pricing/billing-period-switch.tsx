"use client";

import { parseAsStringLiteral, useQueryState } from "nuqs";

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
  /** Server-rendered cards: they read the period from `data-period`. */
  readonly children: ReactNode;
}

/**
 * Monthly / yearly switch for the pricing cards. Both prices are rendered on
 * the server. A shallow URL update switches the visible prices immediately
 * and keeps the period when sharing a link or changing currency or locale.
 */
export const BillingPeriodSwitch = ({
  currency,
  label,
  monthly,
  yearly,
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
    <div data-period={period} className="group/period">
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3 sm:mt-8 sm:gap-5">
        {currency && (
          <nav aria-label={currency.label} className={switchStyle}>
            {Object.entries(currency.names).map(([code, name]) => (
              <a
                key={code}
                href={`?currency=${code}${period === BillingPeriod.YEAR ? "&period=year" : ""}`}
                aria-current={code === currency.current ? "true" : undefined}
                className={optionStyle}
              >
                {name}
              </a>
            ))}
          </nav>
        )}
        <div role="group" aria-label={label} className={switchStyle}>
          {options.map(({ value, text }) => (
            <button
              key={value}
              type="button"
              aria-pressed={period === value}
              onClick={() => void setPeriod(value)}
              className={optionStyle}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      {children}
    </div>
  );
};

const switchStyle =
  "bg-muted flex max-w-full items-stretch gap-1 rounded-full p-1";
const optionStyle =
  "text-muted-foreground aria-[current]:bg-background aria-[current]:text-foreground aria-pressed:bg-background aria-pressed:text-foreground focus-visible:ring-ring inline-flex min-h-11 items-center justify-center rounded-full px-3 text-center text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none aria-[current]:shadow-sm aria-pressed:shadow-sm sm:px-4";
