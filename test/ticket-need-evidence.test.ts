import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Context} from '@temporalio/activity';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import type {BackendSelection} from '../src/agents/backend-config.ts';
import {codebaseMemoryAppData,codebaseMemoryProjectId} from '../src/memory/codebase-memory.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {GitDelivery} from '../src/project/git.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {FactoryStore} from '../src/store.ts';
import {TicketCheckTokenBudget} from '../src/contracts/ticket-need-budget.ts';
import {captureGoalManifest,prepareGoalTicketCheck,readGoalTicketCheck,removeGoalTicketProbe} from '../src/temporal/goal-preparation.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

test('planning and dispatch reach a decision from bounded pinned evidence in a large repository',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-need-evidence-')),repo=join(root,'repo'),state=join(root,'state');
  mkdirSync(repo);mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const git=new GitDelivery(),command=(...args:string[])=>git.command(repo,...args);
  await command('init','-b','main');
  const commit=async(message:string)=>{
    await command('add','.');
    await command('-c','user.name=Proof','-c','user.email=proof@example.invalid','commit','-m',message);
    return command('rev-parse','HEAD');
  };
  mkdirSync(join(repo,'src'));mkdirSync(join(repo,'archive'));
  const csv='src/csv.ts',schema='src/schema.ts',huge='src/generated.ts',messages='src/messages.ts',timeouts='src/timeouts.ts';
  const symbols='src/export-symbols.ts';
  const environment='src/environment-prefix.ts',runtime='src/runtime.ts';
  const settings='settings.ts';
  const commandFile='commands';
  const namedExports='src/gateway.ts',largeExport='src/telemetry.ts';
  const generatorCases=[
    ['fallback-generator','Enumerate the planets.','src/reader.ts','export function* listPlanets() { yield 1; }'],
    ['fallback-spaced-generator','Enumerate the asteroids.','src/walker.ts','export function * listAsteroids() { yield 1; }'],
    ['fallback-async-generator','Enumerate the comets.','src/stream.ts','export async function *listComets() { yield 1; }'],
    ['fallback-default-generator','Enumerate the galaxies.','src/catalog.ts','export default function*listGalaxies() { yield 1; }'],
  ] as const;
  const retainedDefinition='export const telemetryEnabled = true;';
  writeFileSync(join(repo,environment),'export const prefixAccepted = false;\n');
  writeFileSync(join(repo,runtime),'export const acceptVerbosityFlag = true;\n');
  writeFileSync(join(repo,settings),'export const edition = 2;\n');
  writeFileSync(join(repo,commandFile),'export const edition = 2;\n');
  writeFileSync(join(repo,namedExports),[
    'const localBeacon = true;',
    'export { localBeacon as enableLighthouse };',
    'export {',
    '  // Published names are stable across module moves.',
    '  internalFlag as enableSemaphore,',
    '} from "./runtime.js";',
    'export type { InternalState as ObservatoryState } from "./runtime.js";',
  ].join('\n')+'\n'+'// unrelated implementation\n'.repeat(200));
  writeFileSync(join(repo,largeExport),'observe(telemetryEnabled);\n'.repeat(500)+retainedDefinition+'\n');
  for(const [,,path,declaration] of generatorCases)writeFileSync(join(repo,path),declaration+'\n');
  const supplements=Array.from({length:4},(_,i)=>`src/generated-${i}.ts`);
  writeFileSync(join(repo,csv),'export const csvHeader = false;\n');
  writeFileSync(join(repo,schema),'export const exportVersion = 2;\n');
  const generated='unrelated generated data\n'.repeat(45_000);
  writeFileSync(join(repo,huge),generated+'implements an undocumented rule\n');
  for(const [index,path] of supplements.entries())
    writeFileSync(join(repo,path),(index===3?'implements an undocumented rule\n':'')+generated);
  const messageCases=[
    ['phrase','The CSV export reports Export could not be completed in src/messages.ts.','Export could not be completed'],
    ['backslash','In src\\messages.ts, show Permission denied when export is blocked.','Permission denied'],
    ['parenthesis','The service returns No records found (src/messages.ts).','No records found'],
    ['quoted',"The service reports 'QUEUE:   IT'S EMPTY' in `src/messages.ts`.","Queue: it's empty"],
    ['quoted-slash','Report "GitHub GET readback unavailable on /pulls" in `src/messages.ts`.','GitHub GET readback unavailable on /pulls'],
    ['quoted-path-shape','Report `queue/empty` in `src/messages.ts`.','queue/empty'],
    ['quoted-extension',"Report 'Provider returned results.json' in `src/messages.ts`.",'Provider returned results.json'],
  ] as const;
  writeFileSync(join(repo,messages),'unrelated generated data\n'.repeat(12_000)+
    messageCases.map(([, ,message])=>`report(${JSON.stringify(message)});\n`).join('unrelated generated data\n'.repeat(6)));
  const timeoutMessage='The ticket probe reached its time limit';
  const earlierHits="report('the ticket was opened');\n".repeat(12_000);
  const timeoutSource=(message:string)=>earlierHits+
    "report('The ticket probe reached its memory limit');\n"+
    `report('${' '.repeat(2_100)}${message}');\n`;
  writeFileSync(join(repo,timeouts),timeoutSource(timeoutMessage));
  const workflow='src/temporal/ticket-need-workflow.ts';
  mkdirSync(join(repo,'src','temporal'));
  writeFileSync(join(repo,workflow),readFileSync(new URL('../src/temporal/ticket-need-workflow.ts',import.meta.url)));
  mkdirSync(join(repo,'Jane','src','temporal'),{recursive:true});
  writeFileSync(join(repo,'Jane',workflow),`report('${timeoutMessage}');\n`);
  const namedPathCases=[
    ['named-dot-slash','./src/temporal/ticket-need-workflow.ts','already-done'],
    ['named-dot-backslash','.\\src\\temporal\\ticket-need-workflow.ts','already-done'],
    ['named-relative',workflow,'already-done'],
    ['named-quoted-dot',`\`.\\${workflow.replaceAll('/','\\')}\``,'already-done'],
    ['named-backtick-after-label',`file:\`${workflow}\``,'already-done'],
    ['named-parent',`../${workflow}`,'unchecked'],
    ['named-absolute',`C:\\${workflow.replaceAll('/','\\')}`,'unchecked'],
    ['named-root-absolute',`/${workflow}`,'unchecked'],
    ['named-url',`https://example.invalid/${workflow}`,'unchecked'],
    ['named-spaced-profile',`C:\\Users\\Jane Doe\\${workflow.replaceAll('/','\\')}`,'unchecked'],
    ['named-comma-profile',`C:\\Users\\Smith, Jane\\${workflow.replaceAll('/','\\')}`,'unchecked'],
    ['named-apostrophe-profile',`C:\\Users\\O'Jane\\${workflow.replaceAll('/','\\')}`,'unchecked'],
    ['named-link-target',`[source](${workflow})`,'already-done'],
    ['named-link-label',`[${workflow}](https://example.invalid/source)`,'already-done'],
    ['named-link-and-file',`[/api/export](${schema}) ${workflow}`,'already-done'],
    ['named-route-and-file',`/api/export ${workflow}`,'already-done'],
    ['named-quoted-space','`src/export symbols.ts`','unchecked'],
    ['named-double-quote',`"${workflow}"`,'unchecked'],
    ['named-unpinned','src/never-existed.ts','unchecked'],
  ] as const;
  const markdownReferenceCases=[
    ['named-reference-definition',`[source]: ${workflow}`],
    ['named-indented-reference-definition',`   [source]: <./${workflow}>`],
    ['named-reference-continuation',`[source]:\n  .\\${workflow.replaceAll('/','\\')}`],
    ['named-reference-label',`[see ${workflow} here][source]`],
  ] as const;
  const separatePathCases=[
    ['named-after-drive-path',`Ignore C:\\Temp\\old.ts. Report ${timeoutMessage} in ./${workflow}.`],
    ['named-after-unc-path',`Ignore \\\\server\\share\\old.ts! Report ${timeoutMessage} in ${workflow}.`],
    ['named-after-spaced-drive-path',`Ignore C:\\Program Files\\old.ts? Report ${timeoutMessage} in .\\${workflow.replaceAll('/','\\')}.`],
    ['named-after-url',`See https://example.invalid/${workflow} and report ${timeoutMessage} in ./${workflow}.`],
    ['named-in-bracketed-prose',`Report ${timeoutMessage} [see \`${workflow}\` for context].`],
  ] as const;
  const sameSentenceCases=[
    ['drive','C:\\Temp\\old.ts'],
    ['unc','\\\\server\\share\\old.ts'],
    ['spaced-drive','C:\\Program Files\\old.ts'],
  ].flatMap(([kind,outside])=>[
    ['bare',workflow],
    ['dot-slash','./'+workflow],
    ['dot-backslash','.\\'+workflow.replaceAll('/','\\')],
  ].map(([form,hint])=>[
    'named-after-'+kind+'-in-prose-'+form,
    'Ignore '+outside+' and report '+timeoutMessage+' in '+hint+'.',
  ] as const));
  const symbolDefinition='export const readExportState = 2;';
  writeFileSync(join(repo,symbols),`report('Export status');\n${generated}${symbolDefinition}\n`);
  writeFileSync(join(repo,'src/export symbols.ts'),`report('${timeoutMessage}');\n`);
  const small=await commit('Initial export implementation');
  const historicalPaths=['src/provider-wait-slot.ts','src/legacy export.ts','src/retired-export.ts','retiredCommands','recipes','Taskfile'] as const;
  for(const path of historicalPaths)writeFileSync(join(repo,path),'export const enabled = true;\n');
  const added=await commit('Implement the retired exports');
  for(const path of historicalPaths)rmSync(join(repo,path));
  const removedExports=await commit('Revert the retired exports');
  const expectedHistory=`${await command('rev-parse','--short',removedExports)} Revert the retired exports\n`+
    `${await command('rev-parse','--short',added)} Implement the retired exports`;
  for(let i=0;i<32;i++)writeFileSync(join(repo,'archive',`entry-${i}.txt`),`unrelated archive ${i}\n`.repeat(2_000));
  const original=await commit('Import unrelated archive');
  const project={id:'need',repo,target:'main',checks:[],codebaseMemory:false,tracker:{type:'github' as const,repo:'acme/widgets'}};
  store.registerProject(project);
  store.fenceDrainedRepository(repo,'fixture-route');
  store.selectTemporalRoute(repo,'fixture-route');
  const tracker=fakeTrackerTools(root);
  writeFileSync(join(root,'calls.jsonl.body'),'Existing ticket');
  t.mock.method(Context,'current',()=>({info:{scheduledTimestampMs:Date.now(),scheduleToCloseTimeoutMs:30_000},
    cancellationSignal:new AbortController().signal}));
  for(const name of ['GH_EXECUTABLE','FAKE_TRACKER_LOG'] as const){
    const previous=process.env[name];process.env[name]=tracker.env[name];
    t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
  }
  const cases=[['csv','Enable csvHeader in src/csv.ts.',csv,'still-needed'],
    ['schema','Set exportVersion to 2 in src/schema.ts!',schema,'already-done'],
    ['unknown',`${[huge,...supplements].join(', ')} implements an undocumented rule`,huge,'unchecked'],
    ['symbol','exportVersion is 2',schema,'already-done'],
    ['fallback-file','Accept the environment prefix.',environment,'still-needed'],
    ['fallback-symbol','Accept the verbosity flag.',runtime,'already-done'],
    ['fallback-alias','Enable the lighthouse.',namedExports,'already-done','localBeacon as enableLighthouse'],
    ['fallback-multiline-alias','Enable the semaphore.',namedExports,'already-done','internalFlag as enableSemaphore'],
    ['fallback-type-alias','Expose the observatory state.',namedExports,'already-done','InternalState as ObservatoryState'],
    ['fallback-private-alias','Expose `localBeacon`.','','unchecked'],
    ['fallback-declaration','Enable telemetry.',largeExport,'already-done',retainedDefinition],
    ...generatorCases.map(([key,item,path,declaration])=>[key,item,path,'already-done',declaration] as const),
    ['fallback-empty','Require "unrelated archive" during quincunx processing.','','unchecked'],
    ...messageCases.map(([key,item,message])=>[key,item,messages,'already-done',message] as const),
    ['timeout',`Report when the ticket probe reached its time limit in ${timeouts}.`,timeouts,'already-done',timeoutMessage],
    ...namedPathCases.map(([key,hint,expected])=>
      [key,expected==='unchecked'?`Report a boundary message in ${hint}.`:`Report ${timeoutMessage} in ${hint}.`,workflow,expected,timeoutMessage] as const),
    ...markdownReferenceCases.map(([key,item])=>[key,`${item} "${timeoutMessage}"`,workflow,'already-done',timeoutMessage] as const),
    ...[...separatePathCases,...sameSentenceCases].map(([key,item])=>[key,item,workflow,'already-done',timeoutMessage] as const),
    ['quote-rank',`The ticket probe reached its memory limit is obsolete.\nUse "TIME   LIMIT" in ${timeouts} for the ticket probe reached its memory limit.`,timeouts,'already-done','time limit'],
    ['contractions',`Don't emit code from ${schema} when it's compiled. Set the version to 2.`,schema,'already-done'],
    ['symbol-with-prose',`Export status uses readExportState in \`${symbols}\`.`,symbols,'already-done','Export status',symbolDefinition],
    ['symbol-with-quote',`"Export status" and readExportState agree in \`${symbols}\`.`,symbols,'already-done','Export status',symbolDefinition],
    ['history-backtick',`Restore the reverted implementation in \`${historicalPaths[0]}\`.`,historicalPaths[0],'still-needed'],
    ['history-double-quote',`Restore "${historicalPaths[1]}" after its revert.`,historicalPaths[1],'still-needed'],
    ['history-single-quote',`Restore '${historicalPaths[2].replace('/', '\\')}' after its revert.`,historicalPaths[2],'still-needed'],
  ] as const;
  const indexedCases=[
    ['index-match','Recognize shell drive aliases.',environment,'still-needed'],
    ['index-inline-symbols','Recognize `prefixPolicy`, `drive_prefix` and `aliases`.',environment,'still-needed'],
    ['index-directory-names','Recognize shell drive aliases for `archive` and `src`.',environment,'still-needed'],
    ...['e.g.','i.e.','et al.','vs.','shell.alias'].map((token,index)=>
      [`index-prose-${index}`,`Recognize shell drive aliases (${token} shell drives).`,environment,'still-needed'] as const),
    ['index-satisfied','Allow diagnostic toggles.',symbols,'already-done',symbolDefinition],
    ['index-inconclusive','Explain the option defaults.',runtime,'unchecked'],
    ['index-empty','Accept the environment prefix.','','unchecked'],
    ['index-unavailable','Accept the verbosity flag.',runtime,'already-done'],
    ['index-stale','Recognize the environment prefix.',environment,'still-needed'],
    ['index-named',`Enable csvHeader in ${csv}.`,csv,'still-needed'],
    ['index-root-file',`Keep edition 2 in ${settings}.`,settings,'already-done'],
    ['index-extensionless-file',`Keep edition 2 in \`${commandFile}\`.`,commandFile,'already-done'],
    ...historicalPaths.slice(3).map((path,index)=>
      [`index-history-${index}`,`Recognize aliases again in \`${path}\`.`,path,'still-needed'] as const),
  ] as const;
  const acceptance=cases.map(([,item])=>item);
  const plan=cases.map(([key,item],index)=>({key,outcome:caseOutcome(item,item.replace(/[\r\n\u2028\u2029]+\s*/g,' ')),acceptance:[item],covers:[index],
    dependencies:[],ticket:{ref:`#${41+index}`}}));
  const draft=store.createIntake(project.id,'Export changes');
  const intake=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,
    brief:{outcome:'Export changes',acceptance,dependencies:[]},plan,instructions:captureInstructions(state)});
  const bindTickets=(id:string,items:readonly (readonly [string,string,...unknown[]])[],first:number)=>{
    for(const [offset,[outcome,title]] of items.entries())
      assert.ok(store.claimTicket({intake:id,outcome,title,created:false,ticket:{
        tracker:'github',id:String(first+offset),url:`https://github.com/acme/widgets/issues/${first+offset}`,
      }}));
  };
  bindTickets(intake.id,cases,41);
  assert.equal(store.tickets(intake.id).length,cases.length);
  const codex={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
  const backend:BackendSelection={configuration:{version:1,roles:{orchestrator:codex,developer:codex,verifier:codex,triage:codex}},
    commands:{codex:{executable:process.execPath,args:[]}}};
  const manifest=await captureGoalManifest(store,intake.id,intake.revision,join(state,'artifacts'),backend);
  store.registerProject({...project,codebaseMemory:true});
  const indexedDraft=store.createIntake(project.id,'Check source discovery');
  const indexedAcceptance=indexedCases.map(([,item])=>item);
  const indexedIntake=store.updateIntake(indexedDraft.id,indexedDraft.revision,{ready:true,pending:false,
    brief:{outcome:'Check source discovery',acceptance:indexedAcceptance,dependencies:[]},
    plan:indexedCases.map(([key,item],index)=>({key,outcome:caseOutcome(item,item),acceptance:[item],covers:[index],dependencies:[],ticket:{ref:`#${200+index}`}})),
    instructions:captureInstructions(state)});
  bindTickets(indexedIntake.id,indexedCases,200);
  const indexedManifest=await captureGoalManifest(store,indexedIntake.id,indexedIntake.revision,join(state,'indexed-artifacts'),backend);
  const install=join(codebaseMemoryAppData()!,'Programs','codebase-memory-mcp'),indexCalls=join(root,'index-calls');
  mkdirSync(install,{recursive:true});
  writeFileSync(join(install,'installed.json'),JSON.stringify({version:'0.12.1',executable:process.execPath,
    sha256:createHash('sha256').update(readFileSync(process.execPath)).digest('hex')}));
  writeFileSync(join(repo,'cli'),`const {appendFileSync}=require('node:fs');
    const assert=require('node:assert/strict');
    const [,,quiet,json,command,args]=process.argv;
    assert.deepEqual([quiet,json],['--quiet','--json']);
    const input=JSON.parse(args);
    assert.equal(input.project,${JSON.stringify(codebaseMemoryProjectId(repo))});
    const respond=data=>process.stdout.write(JSON.stringify({content:[{type:'text',text:JSON.stringify(data)}]}));
    if(command==='index_status'){
      respond({project:input.project,status:'ready',root_path:process.cwd()});
      return;
    }
    assert.equal(command,'search_graph');
    const query=input.query.toLowerCase();
    appendFileSync(${JSON.stringify(indexCalls)},query+'\\n');
    if(query.includes('verbosity')) process.exit(1);
    const paths=query.includes('aliases')?[${JSON.stringify(environment)},'src/uncommitted.ts']:
      query.includes('diagnostic')?[${JSON.stringify(symbols)}]:query.includes('defaults')?[${JSON.stringify(runtime)}]:
      query.includes('recognize')?['src/uncommitted.ts']:[];
    const rows=paths.map(path=>[input.project+'.module.readExportState','Function',path,'1-1',0]);
    respond({cols:['qn','label','file','lines','rank'],rows,total:rows.length});`);
  writeFileSync(join(repo,'src/uncommitted.ts'),'export const prefixAccepted = true;\n');
  const limits=new Map<string,number>(),removed:string[]=[];
  const rejectedPathDetail='The rejected path supplied no pinned files or history.';
  const emptyDetail='no files named or located';
  const discover=async(cwd:string,target:string,path:string,observe:(output:string)=>void)=>{
    const listing=await git.command(cwd,'ls-tree','-r','--name-only',target);
    observe(listing);
    // A broad discovery strategy reads candidates in tree order and stops when it finds the target file.
    for(const entry of listing.split('\n')){
      const file=await git.command(cwd,'show',`${target}:${entry}`);
      observe(file);
      if(entry===path)return file;
    }
  };
  const meter=(limit:number)=>{
    const budget=new TicketCheckTokenBudget(limit);
    let tokens=0;
    return {read(output:string){budget.observe('turn',tokens+=Math.ceil(Buffer.byteLength(output)/4));},finish:()=>budget.finish()};
  };
  const control=meter(32_000);
  assert.match((await discover(repo,small,csv,control.read))!,/csvHeader = false/);
  control.finish();
  await assert.rejects(discover(repo,original,csv,meter(32_000).read),{code:'TICKET_CHECK_TOKEN_BUDGET'});
  const mocks={prepareGoalTicketCheck,readGoalTicketCheck,
    async removeGoalTicketProbe(checkout:Parameters<typeof removeGoalTicketProbe>[0]){
      await removeGoalTicketProbe(checkout);removed.push(checkout.path);
    },
    async executeInvocation(spec:Invocation){
      assert.equal(spec.readOnlyTicketCheck,true);
      assert.equal(await git.command(spec.cwd,'rev-parse','HEAD'),spec.mvpGit?.base);
      const {key,target,source}=JSON.parse(spec.stdin!.split('\n').at(-1)!);
      const [, ,path,expectedOutcome,message,definition]=[...cases,...indexedCases].find(item=>item[0]===key)!;
      const changedTimeout=key==='timeout'&&target!==original;
      limits.set(key,spec.ticketCheckTokenLimit!);
      const budget=meter(spec.ticketCheckTokenLimit!);
      let file;
      try{
        budget.read(spec.stdin!);
        file=source?source.files.find((entry:{path:string})=>entry.path===path):{path,text:await discover(spec.cwd,target,path,budget.read)};
        budget.finish();
      }catch(error){
        assert.equal((error as NodeJS.ErrnoException).code,'TICKET_CHECK_TOKEN_BUDGET');
        return {state:'completed',directory:spec.directory,exitCode:1,failureCode:(error as NodeJS.ErrnoException).code};
      }
      if(source){
        assert.ok(Buffer.byteLength(JSON.stringify(source))<=12_000);
        assert.doesNotMatch(JSON.stringify(source),/unrelated archive/);
      }
      if(key.startsWith('index-'))assert.ok(source.files.every((entry:{path:string})=>entry.path!=='src/uncommitted.ts'));
      if(key==='index-inconclusive'){
        assert.ok(file.text.includes('acceptVerbosityFlag'));
        mkdirSync(spec.directory,{recursive:true});
        writeFileSync(join(spec.directory,'stdout.log'),JSON.stringify({ticketCheck:{target,unchecked:'The option defaults are unclear.'}}));
        return {state:'completed',directory:spec.directory,exitCode:0};
      }
      if(key.startsWith('named-')&&expectedOutcome==='unchecked'){
        const suppliedPaths=source.files.map((entry:{path:string})=>entry.path);
        const report=suppliedPaths.length||source.history
          ?{criteria:[{state:'needed',reason:`Rejected hint supplied paths ${suppliedPaths.join(', ')} or path history.`}]}
          :{unchecked:rejectedPathDetail};
        mkdirSync(spec.directory,{recursive:true});
        writeFileSync(join(spec.directory,'stdout.log'),JSON.stringify({ticketCheck:{target,...report}}));
        return {state:'completed',directory:spec.directory,exitCode:0};
      }
      if(key.startsWith('history-')||key.startsWith('index-history-')){
        assert.equal(file,undefined,'the historical file is absent from the pinned tree');
        const report=source.history?.trim()===expectedHistory
          ?{criteria:[{state:'needed',reason:'The implementation was reverted at the pinned target.'}]}
          :{unchecked:'The ticket probe omitted the named file history.'};
        mkdirSync(spec.directory,{recursive:true});
        writeFileSync(join(spec.directory,'stdout.log'),JSON.stringify({ticketCheck:{target,...report}}));
        return {state:'completed',directory:spec.directory,exitCode:0};
      }
      assert.equal(file.path,path);
      if(key==='unknown'){
        assert.match(file.finding,/exceeds the 4,000-byte read limit/);
        assert.match(file.finding,/literal search reached its byte limit/);
        assert.match(source.history,/Initial export implementation/);
        assert.deepEqual(source.files.map((entry:{path:string})=>entry.path),[huge,...supplements]);
        assert.match(source.files.at(-1).finding,/collection reached its literal search byte limit/);
        assert.ok(source.files.every((entry:{excerpt?:string})=>entry.excerpt===undefined),
          'literal matches beyond the per-file and total scan limits are excluded');
      }else if(key.startsWith('fallback-')&&message){
        assert.ok((file.excerpt??file.text)?.includes(message),`${key} needs the pinned export: ${message}`);
        if(key==='fallback-declaration'){
          assert.equal(file.text,undefined);
          assert.ok(Buffer.byteLength(file.excerpt)<=2_000);
        }
      }else if(message){
        assert.equal(file.text,undefined);
        const expected=changedTimeout?'The ticket probe reached its time boundary':message;
        assert.ok(file.excerpt?.includes(expected),`${key} needs the complete pinned match: ${expected}`);
        if(definition){
          assert.ok(file.symbolExcerpt?.includes(definition),`${key} needs the existing exact symbol lookup`);
          assert.ok(Buffer.byteLength(file.symbolExcerpt)<=2_000);
        }
        if(key.startsWith('quoted-'))assert.deepEqual(source.files.map((entry:{path:string})=>entry.path),[path]);
        if(key.startsWith('named-'))assert.deepEqual(source.files.map((entry:{path:string})=>entry.path),
          key==='named-link-and-file'?[schema,path]:[path]);
        if(changedTimeout)assert.doesNotMatch(file.excerpt,/The ticket probe reached its time limit/);
        if(key==='quote-rank')assert.ok(file.excerpt.indexOf(message)<file.excerpt.indexOf('memory limit')||
          !file.excerpt.includes('memory limit'));
        assert.ok(Buffer.byteLength(file.excerpt)<=2_000);
      }else assert.equal(source?.history,undefined,'decisive source needs no history');
      const observation=message?file.excerpt:file.text;
      const report=key==='unknown'?{unchecked:'The generated file exceeds the evidence limit and the rule is unspecified.'}:
        {criteria:[!changedTimeout&&(message||observation.includes('= true')||observation.includes('= 2'))
          ?{state:'satisfied',path:file.path,reason:message??observation.trim()}
          :{state:'needed',reason:observation.trim()}]};
      mkdirSync(spec.directory,{recursive:true});
      writeFileSync(join(spec.directory,'stdout.log'),JSON.stringify({ticketCheck:{target,...report}}));
      return {state:'completed',directory:spec.directory,exitCode:0};
    },
  };
  const symbol=Symbol.for('fixture ticket evidence activities');
  Reflect.set(globalThis,symbol,mocks);
  const hooks=registerHooks({resolve(id,context,next){
    if(id==='@temporalio/workflow'&&/\/ticket-need-workflow\.ts$/.test(context.parentURL??'')){
      const module=`
        export const proxyActivities=()=>globalThis[Symbol.for('fixture ticket evidence activities')];
        export const uuid4=()=>crypto.randomUUID(), isCancellation=()=>false;
        export const CancellationScope={nonCancellable:fn=>fn(), current:()=>({})};
        export class ActivityFailure extends Error {}
        export class TimeoutFailure extends Error {}
      `;
      return {url:'data:text/javascript;base64,'+Buffer.from(module).toString('base64'),shortCircuit:true};
    }
    return next(id,context);
  }});
  t.after(()=>{hooks.deregister();Reflect.deleteProperty(globalThis,symbol);});
  const {checkGoalTicket}=await import('../src/temporal/ticket-need-workflow.ts');
  // The working copy deliberately disagrees with the target until dispatch moves to a new commit.
  writeFileSync(join(repo,csv),'export const csvHeader = true;\n');
  writeFileSync(join(repo,environment),'export const prefixAccepted = true;\n');
  writeFileSync(join(repo,timeouts),timeoutSource('The ticket probe reached its time boundary'));
  const observations=[];
  for(const phase of ['planning','dispatch'] as const){
    for(const [key, item,path,expected] of [...cases,...indexedCases]){
      const selected=key.startsWith('index-')?indexedManifest:manifest;
      const result=await checkGoalTicket(selected,key,phase,[]);
      observations.push({phase,key,expected,outcome:result.check.outcome,detail:result.check.detail,invoked:limits.has(key)});
      assert.equal(result.check.commit,original);
      if(expected==='unchecked'){
        assert.deepEqual(result.check.remaining,[item]);
        assert.equal(result.decision,undefined);
      }
      if(result.check.outcome==='already-done')assert.equal(result.check.covered[0]?.path,path);
    }
  }
  const emptyCases=['fallback-empty','fallback-private-alias','index-empty','named-parent','named-absolute','named-root-absolute','named-url',
    'named-spaced-profile','named-comma-profile','named-apostrophe-profile'];
  assert.deepEqual(observations.filter(item=>item.expected!==item.outcome||
    (emptyCases.includes(item.key)?item.invoked||item.detail!==emptyDetail:
      item.key.startsWith('named-')&&item.expected==='unchecked'&&item.detail!==rejectedPathDetail)),[]);
  assert.ok(observations.filter(item=>item.key==='index-inconclusive').every(item=>item.detail==='The option defaults are unclear.'));
  const queries=readFileSync(indexCalls,'utf8').trim().split('\n');
  assert.equal(queries.length,26,'only enabled, unnamed preparations query the index');
  assert.equal(queries.filter(query=>query.includes('prefixpolicy drive_prefix aliases')).length,2);
  assert.ok(queries.every(query=>!/csvheader|quincunx/.test(query)));
  assert.ok(observations.filter(item=>item.key==='unknown').every(item=>/generated file exceeds the evidence limit/.test(item.detail??'')));
  rmSync(join(repo,'cli'));
  rmSync(join(repo,'src/uncommitted.ts'));
  const updated=await commit('Enable the CSV header');
  writeFileSync(join(repo,timeouts),timeoutSource(timeoutMessage));
  const result=await checkGoalTicket(manifest,'csv','dispatch',[]);
  assert.equal(result.check.commit,updated);
  assert.equal(result.check.outcome,'already-done');
  const timeoutResult=await checkGoalTicket(manifest,'timeout','dispatch',[]);
  assert.equal(timeoutResult.check.commit,updated);
  assert.equal(timeoutResult.check.outcome,'still-needed');
  assert.equal(removed.length,2*(cases.length+indexedCases.length-emptyCases.length)+2);
  assert.ok(removed.every(path=>!existsSync(path)));
  assert.ok(limits.get('csv')!<limits.get('unknown')!);
  assert.ok([...limits.values()].every(limit=>limit<=96_000));
  assert.match(readFileSync(join(repo,csv),'utf8'),/true/);
});
