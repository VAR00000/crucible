// Read the selected version's workflow evidence or answer a retained ticket hold. Never start a Worker.
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [checkout, state, id, operation, outcome, hold, answer] = process.argv.slice(2);
const fromCheckout = path => import(pathToFileURL(join(checkout, 'src', path)).href);
const file = join(state, 'factory.sqlite');
let result = {};
if (operation === 'answer-ticket' && !existsSync(file)) throw Error('Missing eval state for ticket answer');
if (existsSync(file)) {
  const {FactoryStore} = await fromCheckout('store.ts');
  const store = new FactoryStore(file, {readOnly: true});
  try {
    if (operation === 'answer-ticket') {
      const {requestTemporalAnswer} = await fromCheckout('temporal-assignment-status.ts');
      await requestTemporalAnswer(store, id, process.env.HERDR_TEMPORAL_ADDRESS, outcome, {hold, answer});
    } else if (operation === 'recover') {
      result = {intakes: store.intakes(id).map(intake => intake.id)};
    } else {
      const current = store.intake(id);
      const {invocationSpendReport} = await fromCheckout('invocation-cost.ts').catch(error => {
        if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.url?.endsWith('/src/invocation-cost.ts')) throw error;
        return {};
      });
      const {openIntakeQuestion} = await fromCheckout('intake-workflow.ts');
      if (invocationSpendReport) {
        const {normalizedCostState, readCostLedger} = await fromCheckout('cost-budget.ts');
        if (readCostLedger(state, ledger => ledger.goalRows(normalizedCostState(state), id).length)) {
          result.spend = invocationSpendReport(state, store, [current]).goals.find(goal => goal.goal === id)?.spend;
        }
      }
      result.planningQuestion = openIntakeQuestion?.(current);
      result.pendingPlanning = !!current.pending;
      if (current.temporalAdmission?.runId && operation === 'goal') {
        const {inspectTemporalGoalReports} = await fromCheckout('temporal-assignment-status.ts');
        const report = await inspectTemporalGoalReports(store, id, process.env.HERDR_TEMPORAL_ADDRESS, 'dashboard');
        Object.assign(result, report);
      }
    }
  } finally {
    store.close();
  }
}
process.stdout.write(JSON.stringify(result));
