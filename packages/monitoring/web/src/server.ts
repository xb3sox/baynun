import { strategy } from "./providers/server";

export { captureException, reportOutage, wasReportedAsOutage } from "./outage";
export const { flush, initialize, onRequestError } = strategy;
