import {readFileSync} from 'node:fs';

export const ledgerFile = 'test/ci-flakes.json';
export const weekMs = 7 * 24 * 60 * 60 * 1000;

export function readLedger() {
  const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8'));
  if (!ledger.sources || typeof ledger.sources !== 'object' || Array.isArray(ledger.sources) ||
      !Object.values(ledger.sources).every(paths => Array.isArray(paths) && paths.every(path => typeof path === 'string')) ||
      !Array.isArray(ledger.occurrences) || !ledger.occurrences.every(({run, at, file}) =>
        Number.isSafeInteger(run) && Number.isFinite(Date.parse(at)) && typeof file === 'string')) {
    throw Error('Invalid CI flake ledger in ' + ledgerFile);
  }
  return ledger;
}

export function recentOccurrences(occurrences, now) {
  return occurrences.filter(({at}) => {
    const time = Date.parse(at);
    return time >= now - weekMs && time <= now;
  });
}
