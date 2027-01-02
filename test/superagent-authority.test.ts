import './require-harness.ts';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {dashboardActionCli} from '../src/dashboard-action-cli.ts';
import {authorityTable,authorityTableEnd,authorityTableStart,commandAuthority,commandPermissions,delegableOwnerCommands,noticedOwnerCommands,
  selfWideningCommands,setupCommands,whoMayRun} from '../src/superagent/superagent-authority.ts';

// Public #84: one authority model; every command a superagent can run with --as, and every dashboard action, has superagent skill text.
const root=join(import.meta.dirname,'..'),skills=join(root,'skills','superagent');
const cli=readFileSync(join(root,'src','cli.ts'),'utf8');
const reference=readFileSync(join(skills,'crucible-superagent','references','authority.md'),'utf8');
const withoutTable=(text:string)=>{
  const start=text.indexOf(authorityTableStart);
  return start<0?text:text.slice(0,start)+text.slice(text.indexOf(authorityTableEnd));
};

/** Commands whose usage offers --as, plus the owner commands a connected chat runs only with --as. */
function asCommands(){
  const table=cli.slice(cli.indexOf('const commands: Record'),cli.indexOf('const valueOptions'));
  const usage=[...table.matchAll(/^\s*'?([a-z][a-z\- ]*)'?: \{usage:(.*)$/gm)].filter(match=>/superagentUsage|--as/.test(match[2]!)).map(match=>match[1]!);
  const owner=cli.slice(cli.indexOf('const ownerControlCommands=new Set(['),cli.indexOf(']);',cli.indexOf('const ownerControlCommands=new Set([')));
  return [...new Set([...usage,...[...owner.matchAll(/'([a-z][a-z\- ]*)'/g)].map(match=>match[1]!)])];
}

test('every command a superagent can run with --as, and every dashboard action, has an entry in the authority model (#84)',()=>{
  const missing=asCommands().filter(command=>!Object.hasOwn(commandAuthority,command));
  assert.deepEqual(missing,[],'add these commands to src/superagent/superagent-authority.ts');
  const actions=Object.entries(dashboardActionCli).flatMap(([action,entry])=>'cli' in entry?entry.cli.map(command=>[action,command] as const):[])
    .filter(([,command])=>!Object.hasOwn(commandAuthority,command));
  assert.deepEqual(actions,[],'dashboard actions whose commands the authority model lacks');
});

test('each command is named in the superagent skill its entry points to, outside the generated table (#84)',()=>{
  const missing=Object.entries(commandAuthority).filter(([command,entry])=>{
    const file=join(skills,entry.skill);
    return !statSync(file,{throwIfNoEntry:false})?.isFile()||!withoutTable(readFileSync(file,'utf8')).includes(`crucible ${command}`);
  }).map(([command,entry])=>`crucible ${command} (${entry.skill})`);
  assert.deepEqual(missing,[],'describe these commands at task level in the named skill: what for, when, who may run them and their side effects');
});

test('the authority reference holds the table generated from the model (#84)',()=>{
  const start=reference.indexOf(authorityTableStart),end=reference.indexOf(authorityTableEnd);
  assert.ok(start>=0&&end>start,'authority.md keeps its table markers');
  assert.equal(reference.slice(start+authorityTableStart.length,end).trim(),authorityTable(),'run npm run authority:table');
  // The superagent finds it from the router skill.
  assert.match(readFileSync(join(skills,'crucible','SKILL.md'),'utf8'),/\(\.\.\/crucible-superagent\/references\/authority\.md\)/);
  // Every skill link in the table resolves.
  for(const entry of Object.values(commandAuthority))assert.ok(statSync(join(skills,entry.skill),{throwIfNoEntry:false})?.isFile(),entry.skill);
  for(const file of readdirSync(join(skills,'crucible-superagent','references')))assert.ok(!file.includes(' '),file);
});

test('authorization reads its permission, project-owner, self and notice rules from the model (#84)',()=>{
  // The routes the owner-parity tests pin (#826, #929, #76); the model is now their only source.
  assert.deepEqual([...delegableOwnerCommands].sort(),['amend','cancel','continue-dependants','delegate','discard','dismiss','intake','land','narrow','notify handled','pause',
    'project archive','project remove','project unarchive','pull-request','recheck','resume','retry','revoke','run','setup budget','submit','superagent release'].sort());
  assert.deepEqual([...noticedOwnerCommands].sort(),['pause','project remove','resume','superagent install','superagent limits','superagent permissions','superagent remove',
    'superagent reset-session','superagent scope','uninstall','watch register','watch unregister'].sort());
  // What an identity without any grant does on the person's word. Nothing here may change who may do what (SUPERAGENT-016).
  assert.deepEqual([...setupCommands].sort(),['dashboard','doctor','init','notify test','setup checks add','setup coverage','setup decline','setup intake','setup reviewers','setup sync',
    'setup tracker none','setup tracker scope','update']);
  assert.deepEqual([...selfWideningCommands].sort(),['superagent permissions','superagent scope']);
  assert.equal(commandPermissions['superagent pause'],'manage');
  assert.equal(commandPermissions.intake,'start');
  assert.equal(commandPermissions['notify handled'],undefined);
  assert.equal(whoMayRun('cancel'),'permission `cancel`; owner authority for its project; owner authority for all projects');
  assert.equal(whoMayRun('superagent remove'),'owner authority for all projects');
});
