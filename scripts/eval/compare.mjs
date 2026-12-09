#!/usr/bin/env node
import {writeFileSync} from 'node:fs';
import {metrics, identifier, readJson} from './shared.mjs';

const usage = 'Usage: node scripts/eval/compare.mjs <A.json> <B.json> --markdown <report.md>';
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const normalized = value => Number(value.toPrecision(12));
const partial = value => value?.incomplete === true && number(value.known);
const formatted = value => {
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (number(value)) return String(normalized(value));
  if (partial(value)) return normalized(value.known) + ' + unknown';
  return String(value);
};

function totals(rows) {
  return Object.fromEntries(metrics.map(([key]) => {
    if (key === 'status') return [key, rows.length + ' tickets'];
    if (key === 'delivered') return [key, rows.filter(row => row.delivered).length];
    const values = rows.map(row => row[key]);
    const known = values.filter(value => number(value) || partial(value));
    const sum = known.reduce((total, value) => total + (number(value) ? value : value.known), 0);
    return [key, !known.length ? 'unknown' : known.length !== values.length || known.some(partial) ?
      {known: sum, incomplete: true} : sum];
  }));
}

function validate(report) {
  if (report.version !== 1 || typeof report.inputs !== 'string' || typeof report.checkoutCommit !== 'string' ||
      report.complete !== true || !Array.isArray(report.tickets) || !report.tickets.length) {
    throw Error('Expected a complete eval result file');
  }
  const tickets = new Map();
  for (const fields of report.tickets) {
    const row = {guardRefusals: 'unknown', guardObservations: 'unknown', launcherRefusals: 'unknown', ...fields};
    if (!identifier.test(row.id) || tickets.has(row.id) || typeof row.seed !== 'string' ||
        !['delivered', 'ended', 'timed out', 'needs owner', 'error'].includes(row.status) ||
        typeof row.delivered !== 'boolean' || metrics.slice(2).some(([key]) =>
          !number(row[key]) && row[key] !== 'unknown' && !partial(row[key]))) throw Error('Invalid eval result row');
    tickets.set(row.id, row);
  }
  return tickets;
}

function report(a, b) {
  if (a.inputs !== b.inputs) throw Error('Comparison requires matching eval inputs');
  const aRows = validate(a), bRows = validate(b);
  if (aRows.size !== bRows.size || [...aRows].some(([id, row]) => row.seed !== bRows.get(id)?.seed)) {
    throw Error('Comparison requires matching ticket IDs and seed commits');
  }
  const pairs = [...aRows].map(([id, row]) => [id, row, bRows.get(id)]);
  pairs.push(['Total', totals([...aRows.values()]), totals([...bRows.values()])]);
  const columns = ['Ticket', ...metrics.map(([, title]) => title + ' (A → B)')];
  const cells = (left, right, markdown) => metrics.map(([key]) => {
    const before = formatted(left[key]), after = formatted(right[key]);
    const values = before + ' → ' + after;
    return before === after ? values : markdown ? '**' + values + '**' : values + ' *';
  });
  const mdRow = row => '| ' + row.join(' | ') + ' |';
  const caveats = [...aRows.keys()].flatMap(id => {
    const aRow = aRows.get(id), bRow = bRows.get(id);
    const notes = [];
    if (aRow.evidenceIncomplete) notes.push('A workflow evidence incomplete');
    if (bRow.evidenceIncomplete) notes.push('B workflow evidence incomplete');
    if (aRow.expectedOwnerQuestions !== undefined) notes.push('expected owner questions ' + aRow.expectedOwnerQuestions);
    return notes.length ? ['- ' + id + ' (' + notes.join(', ') + ')'] : [];
  });
  const heading = ['A ' + a.checkoutCommit, 'B ' + b.checkoutCommit];
  const table = [columns, ...pairs.map(([label, left, right]) => [label, ...cells(left, right, false)])];
  const widths = columns.map((_, i) => Math.max(...table.map(row => row[i].length)));
  const terminal = [...heading, '', ...table.map(row => row.map((cell, i) => cell.padEnd(widths[i])).join('  ').trimEnd()),
    '', '* changed', ...caveats].join('\n');
  const markdown = ['# Crucible eval comparison', '', ...heading.map(row => '- ' + row), '', mdRow(columns),
    mdRow(columns.map(() => '---')), ...pairs.map(([label, left, right]) => mdRow([label, ...cells(left, right, true)])),
    ...(caveats.length ? ['', ...caveats] : []), ''].join('\n');
  return {terminal, markdown};
}

function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  if (args.length !== 4 || args[2] !== '--markdown' || [args[0], args[1], args[3]].some(arg => !arg.trim() || arg.startsWith('-'))) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  const comparison = report(readJson(args[0]), readJson(args[1]));
  writeFileSync(args[3], comparison.markdown, {flag: 'wx'});
  console.log(comparison.terminal);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
