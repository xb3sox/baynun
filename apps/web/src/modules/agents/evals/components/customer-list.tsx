"use client";

import { useTranslation } from "@workspace/i18n";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { Icons } from "@workspace/ui-web/icons";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Spinner } from "@workspace/ui-web/spinner";

import { RowMenu } from "~/modules/common/records/row-menu";

import { OneLine } from "../../behaviour/one-line";
import { TwoLines } from "../../behaviour/two-lines";
import { ResultStatus } from "./run-results";

import type { EvalScenario, EvalScenarioResult } from "../lib/evals-api";

/** Id of a customer's name, where focus returns after its sheet. */
export const customerRowId = (id: string) => `customer-${id}`;

/** The test customers: who they are, what should happen, what did. */
export function CustomerList({
  customers,
  results,
  isRunning,
  canManage,
  onEdit,
  onDelete,
}: {
  customers: EvalScenario[];
  /** The latest run's results, when loaded. */
  results: EvalScenarioResult[];
  isRunning: boolean;
  canManage: boolean;
  onEdit: (customer: EvalScenario) => void;
  onDelete: (customer: EvalScenario) => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const byId = new Map(results.map((result) => [result.scenarioId, result]));
  const below = "max-md:text-[0.8125rem]";

  return (
    <RecordList
      aria-label={t("agents.evals.title")}
      columns={`minmax(0,1fr) 8rem 7rem 7rem${canManage ? " 2rem" : ""}`}
      headers={[
        t("agents.evals.columns.customer"),
        t("agents.evals.columns.speaks"),
        t("agents.evals.columns.should"),
        t("agents.evals.columns.last"),
      ]}
    >
      {customers.map((customer) => {
        const result = byId.get(customer.id);
        return (
          <RecordRow key={customer.id}>
            <div className="min-w-0">
              {canManage ? (
                <RecordLink
                  render={
                    // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the link writes the name into it
                    <button type="button" id={customerRowId(customer.id)} />
                  }
                  aria-label={t("agents.evals.scenarios.edit", {
                    name: customer.name,
                  })}
                  onClick={() => onEdit(customer)}
                  className="overflow-visible"
                >
                  <TwoLines>{customer.name}</TwoLines>
                </RecordLink>
              ) : (
                <p className="font-medium">
                  <TwoLines>{customer.name}</TwoLines>
                </p>
              )}
              <p className="text-muted-foreground text-[0.8125rem]">
                <OneLine>{customer.goal}</OneLine>
              </p>
              <p className="text-muted-foreground text-[0.8125rem] md:hidden">
                {t(`agents.evals.dialects.${customer.dialect}`)} ·{" "}
                {t(`agents.evals.outcomes.${customer.expectedOutcome}`)}
              </p>
            </div>
            <RecordCell label={t("agents.evals.columns.speaks")}>
              {t(`agents.evals.dialects.${customer.dialect}`)}
            </RecordCell>
            <RecordCell label={t("agents.evals.columns.should")}>
              {t(`agents.evals.outcomes.${customer.expectedOutcome}`)}
            </RecordCell>
            <RecordCell
              label={t("agents.evals.columns.last")}
              phone="below"
              className={below}
            >
              {isRunning ? (
                <span className="inline-flex items-center gap-1.5">
                  <Spinner aria-hidden />
                  {t("agents.evals.run.status.running")}
                </span>
              ) : result ? (
                <ResultStatus result={result} />
              ) : (
                t("agents.evals.notRun")
              )}
            </RecordCell>
            {canManage && (
              <RecordActions>
                <RowMenu name={customer.name}>
                  <DropdownMenuItem onClick={() => onEdit(customer)}>
                    <Icons.Pencil aria-hidden />
                    {t("common:edit")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => onDelete(customer)}
                  >
                    <Icons.Trash aria-hidden />
                    {t("common:delete")}
                  </DropdownMenuItem>
                </RowMenu>
              </RecordActions>
            )}
          </RecordRow>
        );
      })}
    </RecordList>
  );
}
