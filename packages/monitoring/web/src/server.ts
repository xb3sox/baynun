import { strategy } from "./providers/server";

export const { captureException, flush, initialize, onRequestError } = strategy;
