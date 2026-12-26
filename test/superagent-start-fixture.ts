import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {type TestContext} from 'node:test';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {cliDouble,fixture,fixtureGit,limits} from './superagent-fixture.ts';

export function startFixture(t:TestContext,settings:Record<string,unknown>={}){
  let opened:FactoryStore|undefined;
  t.after(()=>opened?.close());
  const {state,queue}=fixture(t),{repo,git}=fixtureGit(state),file=join(state,'factory.sqlite');
  const config=join(repo,'crucible.json'),request=join(state,'request.txt'),brief=join(state,'brief.json'),dispatch=join(state,'dispatched.json');
  const turn=join(state,'planning-turn.json'),delegations=join(state,'delegations.log'),delegationFailure=join(state,'delegation-fails');
  const original={id:'sample',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}],...settings};
  const configure=(changes:Record<string,unknown>={})=>writeFileSync(config,JSON.stringify({...original,...changes}));
  configure();
  const store=opened=new FactoryStore(file);
  store.registerProject(loadProject(config));
  writeFileSync(request,'Use JSON.');
  writeFileSync(brief,JSON.stringify({outcome:'Use JSON.',acceptance:['The response is JSON.']}));
  const token='sa_'+randomBytes(32).toString('base64url'),name='lookout';
  // No test here waits a claim out, and a loaded Windows runner spends more than the fixture's 5 s lease between a claim and its check (#968).
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits,leaseMs:120_000});
  const tracker=fakeTrackerTools(state);
  const run=cliDouble(state,{
    './backend-model-inspection.ts':`export async function inspectBackendModels(){ throw Error('Unexpected provider probe'); }`,
    './temporal-delegation.ts':`
      import {appendFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
      import {openTickets} from ${JSON.stringify(new URL('../src/work/tickets.ts',import.meta.url).href)};
      export function assertIntakeTarget(){}
      export async function processTemporalConsoleTurn(store,_state,id){
        const intake=store.intake(id);
        writeFileSync(${JSON.stringify(dispatch)},JSON.stringify(intake));
        // A test can script what the planning turn settles.
        const turn=existsSync(${JSON.stringify(turn)})?JSON.parse(readFileSync(${JSON.stringify(turn)},'utf8')):{};
        return store.updateIntake(id,intake.revision,{pending:false,...turn});
      }
      export async function delegateSelectedTemporalIntake(store,_state,id){
        appendFileSync(${JSON.stringify(delegations)},id+'\\n');
        if(existsSync(${JSON.stringify(delegationFailure)}))throw Error('The Temporal worker is unreachable.');
        const result=await openTickets(store,id);
        writeFileSync(${JSON.stringify(dispatch)},JSON.stringify(store.intake(id)));
        return result;
      }`,
  },token,state,tracker.env);
  const grant=()=>{
    const result=run(['superagent','permissions',name,'--grant','start','--project',original.id]);
    assert.equal(result.status,0,result.stderr);
    return queue.superagents.get(name).startGrants![0]!;
  };
  const intake=['intake',config,request,'--json'],submit=['submit',config,brief];
  const refuse=(args:string[],reason:RegExp)=>{
    const result=run(args,name);
    assert.equal(result.status,1,result.stderr||'The superagent start succeeded');
    assert.match(result.stderr,reason);
    return result;
  };
  return {state,queue,repo,git,store,original,configure,config,request,brief,dispatch,turn,delegations,delegationFailure,tracker,token,name,run,grant,intake,submit,refuse};
}

export function commitProjectFile(f:ReturnType<typeof startFixture>,message:string){
  f.git('add','crucible.json');
  f.git('commit','--allow-empty','-m',message);
  return spawnSync('git',['rev-parse','HEAD'],{cwd:f.repo,encoding:'utf8'}).stdout.trim();
}
