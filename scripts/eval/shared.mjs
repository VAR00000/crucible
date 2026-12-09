import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const identifier = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function options(args, required) {
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].slice(2), value = args[i + 1];
    if (args[i] !== '--' + name || !required.includes(name) || Object.hasOwn(values, name) ||
        !value?.trim() || value.startsWith('--')) throw Error('Invalid arguments');
    values[name] = value;
  }
  if (required.some(name => !Object.hasOwn(values, name))) throw Error('Missing required arguments');
  return values;
}

export const metrics = [
  ['status', 'Result'], ['delivered', 'Delivered'], ['reviewRounds', 'Review rounds'],
  ['gateRejections', 'Gate rejections'], ['verifierRejections', 'Verifier rejections'],
  ['tokens', 'Tokens'], ['costUsd', 'Cost (USD)'], ['wallMs', 'Wall time (ms)'],
  ['guardRefusals', 'Guard refusals'], ['guardObservations', 'Observed-only guard denials'],
  ['launcherRefusals', 'Launcher refusals'], ['ownerQuestions', 'Owner questions'],
];
