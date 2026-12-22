import {existsSync, lstatSync, readFileSync, realpathSync, readdirSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {guardCommandShape, isGuardCommand} from '../src/guard/guard-command-corpus.ts';

const [artifacts, output, ...extra] = process.argv.slice(2);
if (!output || extra.length) throw Error('Usage: node scripts/extract-guard-commands.mjs <run artifacts> <private corpus.json>');
const parent = realpathSync(dirname(resolve(output)));
for (let folder = parent;; folder = dirname(folder)) {
  if (existsSync(join(folder,'.git'))) throw Error('Store this corpus outside Git checkouts.');
  if (folder === dirname(folder)) break;
}
const file = join(parent,basename(output));
const rows = new Map();
function add(row) {
  if (!isGuardCommand(row)) throw Error('Invalid guard command shape.');
  const {mode,tool,cwd,command} = row;
  const entry = {mode,tool,cwd,command};
  rows.set(JSON.stringify(entry),entry);
}
const stat = lstatSync(file,{throwIfNoEntry:false});
if (stat) {
  if (!stat.isFile() || stat.nlink!==1) throw Error('The corpus must be a regular file.');
  for (const row of JSON.parse(readFileSync(file,'utf8'))) add(row);
}
const folders = [realpathSync(artifacts)];
while (folders.length) {
  const folder = folders.pop();
  for (const entry of readdirSync(folder,{withFileTypes:true})) {
    if (entry.isDirectory()) folders.push(join(folder,entry.name));
    if (basename(folder)!=='mvp-guard' || entry.name!=='admitted-commands.jsonl' || !entry.isFile()) continue;
    for (const line of readFileSync(join(folder,entry.name),'utf8').split('\n').filter(Boolean)) {
      const row = JSON.parse(line);
      if (row?.mode !== 'change') {
        add(row);
        continue;
      }
      if (row.cwd !== '.' || typeof row.tool !== 'string' || typeof row.command !== 'string')
        throw Error('Invalid admitted command record.');
      const shape = guardCommandShape(row.mode,row.tool,row.command);
      if (shape) add(shape);
    }
  }
}
if (!rows.size) throw Error('No supported commands found in the retained run.');
writeFileSync(file,JSON.stringify([...rows.values()],null,2)+'\n',{mode:0o600,flag:stat?'w':'wx'});
console.log(`Saved ${rows.size} command shapes.`);
