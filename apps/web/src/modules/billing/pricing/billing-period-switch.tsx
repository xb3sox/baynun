"use client";

import { useState } from "react";

import type { ReactNode } from "react";

/** The billing period the pricing cards show. */
export const BillingPeriod = {
  MONTH: "month",
  YEAR: "year",
} as const;
export type BillingPeriod = (typeof BillingPeriod)[keyof typeof BillingPeriod];

interface BillingPeriodSwitchProps {
  /** Accessible name of the switch. */
  readonly label: string;
  readonly monthly: string;
  readonly yearly: string;
  /** Server-rendered cards: they read the period from `data-period`. */
  readonly children: ReactNode;
}

/**
 * Monthly / yearly switch for the pricing cards. Both prices are rendered on
 * the server; this only flips `data-period`, which the cards' `group/period`
 * variants read to show one of them. Without JavaScript, monthly shows.
 */
export const BillingPeriodSwitch = ({
  label,
  monthly,
  yearly,
  children,
}: BillingPeriodSwitchProps) => {
  const [period, setPeriod] = useState<BillingPeriod>(BillingPeriod.MONTH);
  const options = [
    { value: BillingPeriod.MONTH, text: monthly },
    { value: BillingPeriod.YEAR, text: yearly },
  ] as const;

  return (
    <div data-period={period} className="group/period">
      <div
        role="group"
        aria-label={label}
        className="bg-muted mx-auto mt-10 flex w-fit gap-1 rounded-full p-1"
      >
        {options.map(({ value, text }) => (
          <button
            key={value}
            type="button"
            aria-pressed={period === value}
            onClick={() => setPeriod(value)}
            className="text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground focus-visible:ring-ring rounded-full px-4 py-1.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none aria-pressed:shadow-sm"
          >
            {text}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
};
