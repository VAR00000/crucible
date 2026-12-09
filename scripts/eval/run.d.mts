interface EvalInput {
  checkout: string;
  repo: string;
  state: string;
  tickets: string;
  output: string;
  address: string;
  namespace: string;
  pollMs?: number;
}
export function runEvaluation(input: EvalInput, observe?: (env: NodeJS.ProcessEnv, checkout: string, state: string,
  intake: string, operation: string, timeout: number,
  decision?: {outcome: string; hold: string; answer: string}) => Promise<object>): Promise<object>;
