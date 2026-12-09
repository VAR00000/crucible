// @ts-check
export {intakeTurnWorkflow} from '../../src/temporal/workflows.ts';

/** @param {import('../../src/assignment-result.ts').GoalOutcomeReceipt[]} receipts */
export async function goalWorkflow(receipts){
  return receipts;
}
