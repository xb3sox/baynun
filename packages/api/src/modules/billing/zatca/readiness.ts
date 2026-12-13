import { getFatooraReporter } from "./phase2";

/**
 * The ZATCA document flows that live billing depends on (#144), and whether
 * each one is built. A live payment, refund or void must get its tax
 * document, so the production guard (`production-config.ts`) refuses live
 * payment keys while a required flow is still a stub. Import-pure: no
 * database or env access.
 */
export interface ZatcaFlow {
  id: string;
  /** Needed before live billing. */
  required: boolean;
  /** Implemented in this build (not a stub). */
  built: boolean;
}

export const ZATCA_FLOWS: readonly ZatcaFlow[] = [
  // Phase 1 simplified tax invoice per confirmed payment (#74): invoice.ts.
  { id: "simplified_invoice", required: true, built: true },
  // Credit note per refund or void of an invoiced payment: credit-note.ts.
  { id: "credit_note", required: true, built: true },
  // Phase 2 (Fatoora reporting): post-launch by the owner's decision on
  // #144 (2026-12-06). Built once `getFatooraReporter` returns a reporter.
  {
    id: "fatoora_reporting",
    required: false,
    built: getFatooraReporter() !== null,
  },
];

/** Ids of the required flows that are still stubs. */
export const requiredZatcaStubs = (
  flows: readonly ZatcaFlow[] = ZATCA_FLOWS,
): string[] => flows.filter((f) => f.required && !f.built).map((f) => f.id);
