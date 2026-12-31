"use client";

import dynamic from "next/dynamic";

import { ChartBones } from "~/modules/analytics/components/chart-bones";

/**
 * The chart loads in its own chunk after the page is interactive: Recharts
 * stays out of the first load, and the server never draws a chart whose size
 * it cannot measure.
 */
export const TrendChart = dynamic(() => import("./trend-chart-frame"), {
  ssr: false,
  loading: () => <ChartBones />,
});
