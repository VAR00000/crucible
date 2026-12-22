import {testModel} from '../../src/install/test-model.ts';
// Opt-in replay of retained native events through real factory observation/storage/reporting; no inference.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {FactoryStore} from '../../src/store.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {openNativeFactory} from '../../src/frontend/native-tools.ts';
import {codexDelegationObserver} from '../../src/frontend/codex-delegation.ts';
import {relayDelegationReports} from '../../src/work/workflow-reports.ts';

const source=resolve(process.argv[2]),events=readFileSync(join(source,'native-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
const session=JSON.parse(readFileSync(join(source,'state/binding.json'),'utf8')).session;
const state=mkdtempSync(resolve('.factory/codex-delegation-replay-')),repo=join(state,'repo');mkdirSync(repo);
execFileSync('git',['init','-b','main'],{cwd:repo,windowsHide:true,stdio:'ignore'});
const store=new FactoryStore(join(state,'factory.sqlite'));store.registerProject({id:'replay',repo,target:'main',checks:[]});
const owner={pid:process.pid,identity:processIdentity(process.pid),token:randomUUID()},backend={cli:'codex',model:testModel.modelId,reasoning:'low'};
const intake=store.createNativeIntake('replay',{owner,session,backend}),binding=join(state,'binding.json');
writeFileSync(binding,JSON.stringify({state,project:'replay',intake:intake.id,session,...owner,backend,bootstrap:'Replay only.'}));
const factory=openNativeFactory(binding),observer=codexDelegationObserver(factory,session,{async request(){return {data:[],nextCursor:null};}});
try{
 await observer.ready;const seen=new Map(),reports=[];
 const log=async(message,options)=>{reports.push({message,...options});};
 await relayDelegationReports(store.intake(intake.id).native,seen,log);
 for(const event of events){observer.accept(event);await relayDelegationReports(store.intake(intake.id).native,seen,log);}
 const tasks=store.intake(intake.id).native.delegations;
 assert.equal(tasks.length,2);const lead=tasks.find(task=>!task.parent),witness=tasks.find(task=>task.parent===lead?.agent);
 assert.equal(lead.status,'running');assert.equal(witness.status,'completed');assert.match(witness.result,/Observed intake ID/);
 assert.ok(witness.operations.some(operation=>operation.tool==='herdr_factory/factory-context'&&operation.status==='returned'));
 assert.ok(reports.some(report=>report.message.includes('Returned result')));assert.ok(reports.some(report=>report.message.includes('factory-context')));
 assert.equal(store.intake(intake.id).native.input,undefined);assert.deepEqual(store.intake(intake.id).messages,[]);assert.deepEqual(store.list(),[]);
 const proof={state,source,tasks,reports,inference:false,
  scope:'Retained native event replay through production observer, real Git/SQLite context and existing report formatting. No native TUI report rendering or fresh collection qualification.'};
 writeFileSync(join(state,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify({state,delegates:tasks.length,reports:reports.length,inference:false}));
}finally{observer.close();factory.close();store.close();}
