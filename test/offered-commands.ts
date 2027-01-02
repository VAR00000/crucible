import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

const root=join(import.meta.dirname,'..');

/** What `crucible --help` offers: each command with its options. */
export function offered(){
  const commands=new Map<string,Set<string>>();
  for(const line of execFileSync(process.execPath,[join(root,'src','cli.ts'),'--help'],{encoding:'utf8'}).split(/\r?\n/)){
    const command=/^\s*crucible ([a-z][a-z-]*(?: [a-z][a-z-]*)*)/.exec(line)?.[1];
    if(!command)continue;
    const options=commands.get(command)??new Set();
    for(const [,option] of line.matchAll(/--([a-z][a-z-]*)/g))options.add(option!);
    commands.set(command,options);
  }
  assert.ok(commands.size>80&&commands.get('intake')?.has('issue'),'crucible --help lists the commands');
  return commands;
}
