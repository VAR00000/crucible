import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {dashboardActionCli} from '../src/dashboard-action-cli.ts';
import {FactoryStore} from '../src/store.ts';
import {authorizeSuperagent} from '../src/superagent-cli.ts';
import {hashSuperagentToken} from '../src/superagent-queue.ts';
import {fixture,fixtureGit,limits} from './superagent-fixture.ts';
import {requireHookFixtureRoot} from './watch-fixtures.ts';

const source=(file:string)=>readFileSync(new URL('../src/'+file,import.meta.url),'utf8');
const matches=(text:string,pattern:RegExp)=>[...text.matchAll(pattern)].map(match=>match[1]!);

/** The action kinds the dashboard server's dispatcher performs for the owner (POST /api/action). */
function dashboardActions(){
  const server=source('dashboard.ts'),actions=source('dashboard-actions.ts'),superagent=source('dashboard-superagent.ts');
  const perform=actions.slice(actions.indexOf('export async function performAction'));
  const page=superagent.slice(superagent.indexOf('export function dashboardSuperagentAction'),superagent.indexOf('export async function dashboardSuperagentStartGrant'));
  // Whitespace-tolerant, so a reformatted dispatcher keeps every action in the set.
  return new Set([...matches(server,/\baction\.kind\s*===\s*['"]([a-z-]+)['"]/g),...matches(perform,/request\.kind\s*===?\s*['"]([a-z-]+)['"]/g),
    ...matches(perform,/\bcase\s+['"]([a-z-]+)['"]\s*:/g),...matches(page,/\bcase\s+['"]([a-z-]+)['"]\s*:/g)]);
}

test('every dashboard owner action has a CLI route an identity with owner authority runs with --as (#76)',async t=>{
  const actions=dashboardActions();
  assert.ok(actions.has('superagent-handle-warning')&&actions.has('dismiss')&&actions.has('superagent-start-grant'),[...actions].join(', '));
  const missing=[...actions].filter(kind=>!Object.hasOwn(dashboardActionCli,kind));
  assert.deepEqual(missing,[],'a dashboard action without a CLI route: add the command and its entry in src/dashboard-action-cli.ts');
  assert.deepEqual(Object.keys(dashboardActionCli).filter(kind=>!actions.has(kind)),[],'a mapping entry for an action the dashboard no longer has');

  // Each mapped command is a CLI command, and owner authority for all projects authorizes it with --as.
  const cli=source('cli.ts'),table=cli.slice(cli.indexOf('const commands: Record<string, CommandSyntax>'));
  const {queue,state}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  queue.installSuperagent({name:'scout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...limits});
  queue.superagents.permissions('lookout',['owner'],[],{project:'*'});
  await queue.requirePrivateSuperagentQueue();
  const commands=new Set(Object.values(dashboardActionCli).flatMap(entry=>'cli' in entry?entry.cli:[]));
  for(const command of commands){
    const key=command.includes(' ')||command.includes('-')?`'${command}'`:command;
    assert.match(table,new RegExp(`\\n\\s*${key.replace(/[-]/g,'\\-')}\\s*:\\s*\\{\\s*usage`),`crucible ${command} is a CLI command`);
    const operands=command.startsWith('superagent ')||command.startsWith('schedule ')?['scout']:['goal'];
    await assert.doesNotReject(authorizeSuperagent(state,command,'lookout',token,randomUUID(),new Map(),operands,[]),`crucible ${command} --as lookout under owner authority`);
  }
  for(const [kind,entry] of Object.entries(dashboardActionCli))if('excluded' in entry)assert.ok(entry.excluded.length>20,`${kind} names why it has no route`);
});

test('a project-scoped identity runs each Needs you and warning action of its project under owner authority, and not another project\'s (#76 review)',async t=>{
  const {queue,state}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url'),farToken='sa_'+randomBytes(32).toString('base64url');
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  for(const id of ['sample','other'])store.registerProject({id,repo,target:'main',checks:[]});
  const goal=store.createIntake('sample','Hold a ticket.',{project:{id:'sample',repo,target:'main',checks:[]}});
  store.close();
  // The production case: an identity scoped to one project with owner authority for it, and one holding owner authority for another.
  queue.installSuperagent({name:'local',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  queue.installSuperagent({name:'far',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(farToken),...limits});
  queue.installSuperagent({name:'scout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('sa_'+randomBytes(32).toString('base64url')),...limits});
  queue.changeSuperagentScope('local',{project:'sample'});
  queue.superagents.permissions('local',['owner'],[],{project:'sample'});
  queue.superagents.permissions('far',['owner'],[],{project:'other'});
  await queue.requirePrivateSuperagentQueue();
  // A sample hold, its escalation to the owner, and a sample event another identity claimed.
  const now=Date.now();
  queue.observe({time:new Date(now).toISOString(),complete:true,active:[goal.id],uncertain:[],candidates:[
    {key:'hold',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',event:{kind:'needs-owner',project:'sample',goal:goal.id,ticket:'#42',reason:'A ticket needs an owner decision.'}},
    {key:'ended',event:{kind:'goal-ended',project:'sample',goal:'g2',ticket:null,state:'failed',reason:'Goal failed.'}}]});
  queue.tickSuperagent(now+limits.pickupMs+1);
  const events=queue.superagents.snapshot().events.map(item=>item.event);
  const hold=events.find(item=>item.kind==='needs-owner')!.id,escalation=events.find(item=>item.kind==='escalation'&&item.relatedEvent===hold)!.id;
  const ended=events.find(item=>item.kind==='goal-ended')!.id;
  queue.superagents.claim(ended,{name:'scout',run:randomUUID()});
  const intake=new Map([['intake',goal.id]]),none=new Map<string,string>();
  // Each project-scoped command with the operands that name a sample goal, event or project. `owner` marks a route that only owner authority opens.
  const routes:Record<string,{operands:string[];fields?:Map<string,string>;owner:boolean}>={
    delegate:{operands:[goal.id,'1'],owner:true},retry:{operands:['capture'],fields:intake,owner:true},'continue-dependants':{operands:[goal.id],owner:true},
    discard:{operands:[goal.id],owner:true},dismiss:{operands:[goal.id],owner:true},pause:{operands:[],fields:intake,owner:true},resume:{operands:[],fields:intake,owner:true},
    cancel:{operands:[],fields:intake,owner:true},amend:{operands:['capture'],fields:intake,owner:true},revoke:{operands:['capture','D1'],fields:intake,owner:true},
    recheck:{operands:['capture'],fields:intake,owner:false},'superagent answer':{operands:[hold,'decision.json'],owner:false},
    'project archive':{operands:['sample'],owner:true},'project unarchive':{operands:['sample'],owner:true},'project remove':{operands:['sample'],owner:true},
    'notify handled':{operands:[escalation],owner:true},'superagent release':{operands:[ended],owner:true},
  };
  const projectScoped=['reply','start','dispatch-as-is','retry','continue-dependants','discard','dismiss','pause','resume','cancel','recheck','amend','revoke','approve','decline',
    'archive','unarchive','remove-project','superagent-handle-warning','superagent-release'];
  for(const kind of projectScoped){
    const entry=dashboardActionCli[kind]!;
    assert.ok('cli' in entry,kind);
    const command=entry.cli.find(item=>Object.hasOwn(routes,item));
    assert.ok(command,`${kind} has a route a project-scoped identity runs: ${entry.cli.join(', ')}`);
    const {operands,fields=none,owner}=routes[command]!;
    const local=await authorizeSuperagent(state,command,'local',token,randomUUID(),fields,operands,[]);
    if(owner)assert.equal(local.owner,'sample',`crucible ${command} runs under local's owner authority for sample`);
    if(owner&&command!=='superagent release')
      await assert.rejects(authorizeSuperagent(state,command,'far',farToken,randomUUID(),fields,operands,[]),/Missing permission '/,
        `crucible ${command} on a sample ${kind} is refused to far`);
  }
});
