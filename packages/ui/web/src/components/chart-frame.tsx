"use client";

import * as React from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";

import { cn } from "@workspace/ui";

import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "#components/chart";
import { useDirection } from "#components/direction";

import type { ChartConfig } from "#components/chart";

/** The only chart types the app uses; anything else goes through `chart`. */
export const CHART_FRAME_KINDS = ["bar", "line", "area"] as const;
export type ChartFrameKind = (typeof CHART_FRAME_KINDS)[number];

/** Digit script for chart numbers: the workspace setting, else the locale's. */
export type ChartDigits = "latn" | "arab";

export interface ChartFrameSeries {
  /** Key of the value in each datum. */
  key: string;
  label: string;
}

export interface ChartFrameProps<TDatum extends Record<string, unknown>> {
  kind: ChartFrameKind;
  data: readonly TDatum[];
  /** Key of the category (X axis) in each datum, e.g. the month. */
  xKey: keyof TDatum & string;
  /** Header of the category column in the accessible table. */
  xLabel: string;
  /** Up to five series, colored chart-1..chart-5 in order. */
  series: readonly ChartFrameSeries[];
  /** UI language for `Intl.NumberFormat`, e.g. "ar" or "en". */
  locale: string;
  /** Workspace digit setting; follows the locale when omitted. */
  digits?: ChartDigits;
  /** Extra `Intl.NumberFormat` options (percent, currency…). */
  numberFormat?: Intl.NumberFormatOptions;
  /** Formats category values on the X axis, tooltip and table. */
  formatX?: (value: string | number) => string;
  /** Text summary of what the chart shows, rendered as the figcaption. */
  summary: React.ReactNode;
  /** Shown instead of the chart when every value is zero or missing. */
  emptyMessage: React.ReactNode;
  /** Overrides the direction from `DirectionProvider`. */
  dir?: "ltr" | "rtl";
  className?: string;
  chartClassName?: string;
  /** Whole-number values (counts): no fractional ticks on the value axis. */
  integer?: boolean;
}

/**
 * A bar, line or area chart that flips for RTL (latest category on the left,
 * value axis on the right), uses the baynun chart tokens, formats numbers with
 * the workspace digit setting and tabular figures, swaps flat zero lines for
 * a no-data state and carries a figcaption plus a screen-reader table. The
 * drawing itself is hidden from assistive tech.
 */
export function ChartFrame<TDatum extends Record<string, unknown>>({
  kind,
  data,
  xKey,
  xLabel,
  series,
  locale,
  digits,
  numberFormat,
  formatX,
  summary,
  emptyMessage,
  dir,
  className,
  chartClassName,
  integer = false,
}: ChartFrameProps<TDatum>) {
  const contextDir = useDirection();
  const { xReversed, yOrientation } = chartAxisLayout(dir ?? contextDir);
  const formatter = React.useMemo(
    () => createChartNumberFormat(locale, digits, numberFormat),
    [locale, digits, numberFormat],
  );
  const categoryFormatter = React.useMemo(
    () => createChartNumberFormat(locale, digits),
    [locale, digits],
  );
  const formatValue = (value: number) => formatter.format(value);
  const formatCategory = (value: unknown) => {
    if (formatX && (typeof value === "string" || typeof value === "number")) {
      return formatX(value);
    }
    return formatCategoryValue(value, categoryFormatter);
  };
  const keys = series.map((s) => s.key);
  const hasData = hasChartData(data, keys);

  return (
    <figure
      data-slot="chart-frame"
      className={cn("flex flex-col gap-2 tabular-nums", className)}
    >
      {hasData ? (
        <ChartContainer
          config={toChartConfig(series)}
          className={cn("aspect-auto h-56 w-full", chartClassName)}
          aria-hidden
        >
          {renderChart({
            kind,
            data: [...data],
            xKey,
            keys,
            xReversed,
            yOrientation,
            formatValue,
            formatCategory,
            hasLegend: series.length > 1,
            integer,
          })}
        </ChartContainer>
      ) : (
        <div
          data-slot="chart-frame-empty"
          className={cn(
            "text-muted-foreground flex h-56 w-full items-center justify-center rounded-lg border border-dashed p-4 text-center text-sm",
            chartClassName,
          )}
        >
          {emptyMessage}
        </div>
      )}
      <figcaption className="text-muted-foreground text-sm">
        {summary}
      </figcaption>
      {hasData && (
        // A table cannot shrink to `sr-only` size and would widen the page.
        <div className="sr-only">
          <table>
            <thead>
              <tr>
                <th scope="col">{xLabel}</th>
                {series.map((s) => (
                  <th key={s.key} scope="col">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((datum, index) => (
                <tr key={index}>
                  <th scope="row">{formatCategory(datum[xKey])}</th>
                  {series.map((s) => (
                    <td key={s.key}>{formatCell(datum[s.key], formatter)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}

interface RenderChartOptions {
  kind: ChartFrameKind;
  data: Record<string, unknown>[];
  xKey: string;
  keys: string[];
  xReversed: boolean;
  yOrientation: "left" | "right";
  formatValue: (value: number) => string;
  formatCategory: (value: unknown) => string;
  hasLegend: boolean;
  integer: boolean;
}

function renderChart({
  kind,
  data,
  xKey,
  keys,
  xReversed,
  yOrientation,
  formatValue,
  formatCategory,
  hasLegend,
  integer,
}: RenderChartOptions) {
  const shared = (
    <>
      <CartesianGrid vertical={false} />
      <XAxis
        dataKey={xKey}
        reversed={xReversed}
        tickLine={false}
        axisLine={false}
        tickMargin={8}
        minTickGap={16}
        tickFormatter={formatCategory}
      />
      <YAxis
        orientation={yOrientation}
        tickLine={false}
        axisLine={false}
        width="auto"
        allowDecimals={!integer}
        tickFormatter={formatValue}
      />
      <ChartTooltip
        cursor={false}
        content={
          <ChartTooltipContent
            labelFormatter={(_, payload) =>
              formatCategory(tooltipCategory(payload, xKey))
            }
            valueFormatter={formatValue}
          />
        }
      />
      {hasLegend && <ChartLegend content={<ChartLegendContent />} />}
    </>
  );
  const chartProps = {
    data,
    margin: { top: 8, left: 0, right: 0 },
    accessibilityLayer: false,
  };

  if (kind === "line") {
    return (
      <LineChart {...chartProps}>
        {shared}
        {keys.map((key) => (
          <Line
            key={key}
            dataKey={key}
            type="monotone"
            stroke={`var(--color-${key})`}
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    );
  }

  if (kind === "area") {
    return (
      <AreaChart {...chartProps}>
        {shared}
        {keys.map((key) => (
          <Area
            key={key}
            dataKey={key}
            type="monotone"
            stroke={`var(--color-${key})`}
            fill={`var(--color-${key})`}
            fillOpacity={0.2}
            isAnimationActive={false}
          />
        ))}
      </AreaChart>
    );
  }

  return (
    <BarChart {...chartProps}>
      {shared}
      {keys.map((key) => (
        <Bar
          key={key}
          dataKey={key}
          fill={`var(--color-${key})`}
          radius={4}
          isAnimationActive={false}
        />
      ))}
    </BarChart>
  );
}

/** Recharts has no RTL mode: reverse the category axis and move the value axis. */
export function chartAxisLayout(dir: "ltr" | "rtl") {
  const isRtl = dir === "rtl";
  return {
    xReversed: isRtl,
    yOrientation: isRtl ? ("right" as const) : ("left" as const),
  };
}

/** The baynun chart token for the series at `index` (chart-1..chart-5). */
export function chartSeriesColor(index: number) {
  return `var(--chart-${(index % 5) + 1})`;
}

/** Locale-aware number format; `digits` forces Latin or Arabic-Indic digits. */
export function createChartNumberFormat(
  locale: string,
  digits?: ChartDigits,
  options?: Intl.NumberFormatOptions,
) {
  return new Intl.NumberFormat(locale, {
    ...options,
    ...(digits ? { numberingSystem: digits } : {}),
  });
}

/** True when at least one series has a non-zero numeric value. */
export function hasChartData(
  data: readonly Record<string, unknown>[],
  keys: readonly string[],
) {
  return data.some((datum) =>
    keys.some((key) => {
      const value = datum[key];
      return typeof value === "number" && Number.isFinite(value) && value !== 0;
    }),
  );
}

/**
 * The hovered datum's category. The shadcn tooltip only forwards string
 * labels and otherwise passes the series label, so read it from the payload.
 */
export function tooltipCategory(
  payload: readonly { payload?: Record<string, unknown> }[] | undefined,
  xKey: string,
): unknown {
  return payload?.[0]?.payload?.[xKey];
}

function toChartConfig(series: readonly ChartFrameSeries[]): ChartConfig {
  return Object.fromEntries(
    series.map((s, index) => [
      s.key,
      { label: s.label, color: chartSeriesColor(index) },
    ]),
  );
}

function formatCategoryValue(value: unknown, formatter: Intl.NumberFormat) {
  return typeof value === "number" ? formatter.format(value) : String(value);
}

function formatCell(value: unknown, formatter: Intl.NumberFormat) {
  return typeof value === "number" && Number.isFinite(value)
    ? formatter.format(value)
    : "—";
}
