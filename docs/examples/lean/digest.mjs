import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Owner helper. Print a proposed digest without changing any approved check.
const [proof = 'Escrow.lean', comparison = 'check.mjs'] = process.argv.slice(2);
const inputs = [proof, comparison, 'lean-toolchain'].map(path =>
  readFileSync(path, 'utf8').replaceAll('\r\n', '\n'));
console.log(createHash('sha256').update(JSON.stringify(inputs)).digest('hex'));
