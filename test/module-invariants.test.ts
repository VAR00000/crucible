import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join,posix} from 'node:path';
import {test} from 'node:test';
import {closedCaseBlock} from '../src/contracts/case-blocks.ts';
import {lostCauses} from './lost-causes.ts';

// The rules (AREA-001 and so on, kept with the development docs) about how the source is written, rather than how it behaves.
const {sourceFiles}=await import(new URL('../scripts/module-boundaries.mjs',import.meta.url).href) as {sourceFiles:()=>string[]};
const root=join(import.meta.dirname,'..'),files=sourceFiles();
const read=(path:string)=>readFileSync(join(root,path),'utf8');

/** The modules a source text loads at run time. Type-only imports, `import('…').Type` included, are erased and do not count. */
function loaded(text:string):string[]{
  const statement=/^\s*(?:import|export)\b(?!\s+type\b)([^'";]*?)\bfrom\s*(['"])([^'"\n]+)\2|^\s*import\s*(['"])([^'"\n]+)\4|\b(?:await\s+import|require)\s*\(\s*(['"])([^'"\n]+)\6\s*\)/gm;
  return [...text.matchAll(statement)].flatMap(match=>{
    const names=/^\s*\{([^}]*)\}\s*$/.exec(match[1]??'')?.[1]?.split(',').filter(name=>name.trim());
    return names?.length&&names.every(name=>/^\s*type\s/.test(name))?[]:[(match[3]??match[5]??match[7])!];
  });
}

/** Every import chain from `entry` that ends in a package or Node module `allowed` does not accept, and the files it walked. */
function outsideLoads(entry:string,allowed:(name:string)=>boolean):{chains:string[];walked:number}{
  const from=new Map<string,string|undefined>([[entry,undefined]]),chains:string[]=[];
  for(const file of from.keys())for(const name of loaded(read('src/'+file))){
    if(name.startsWith('.')){
      const target=posix.join(posix.dirname(file),name);
      if(!from.has(target))from.set(target,file);
    }else if(!allowed(name)){
      const chain=[name];
      for(let step:string|undefined=file;step;step=from.get(step))chain.unshift(step);
      chains.push(chain.join(' -> '));
    }
  }
  return {chains,walked:from.size};
}

/** Each call to one of `names` with its arguments, up to the matching parenthesis. */
function calls(text:string,names:string):{line:number;call:string}[]{
  return [...text.matchAll(new RegExp(`(?<![.\\w])(?:${names})\\(`,'g'))].map(match=>{
    let depth=0,end=match.index+match[0].length-1;
    for(;end<text.length;end++){
      if(text[end]==='(')depth++;
      else if(text[end]===')'&&!--depth)break;
    }
    return {line:text.slice(0,match.index).split('\n').length,call:text.slice(match.index,end+1)};
  });
}

test('the workflow bundle imports no Node module (TEMPORAL-001)',()=>{
  const {chains,walked}=outsideLoads('temporal/workflows.ts',name=>name.startsWith('@temporalio/'));
  assert.ok(walked>30,'the walk follows the imports of workflows.ts');
  assert.deepEqual(chains,[],'move this work into an activity, or the pure part into its own file');
});

test('the decision and view modules do no I/O (DASHBOARD-002)',()=>{
  const pure=files.filter(file=>/^dashboard\/(?:dashboard-model|dashboard-rules|dashboard-usage|.+-view)\.ts$/.test(file));
  assert.ok(pure.length>=4);
  // Calling a function of another file that does I/O is left to review: those files also hold pure functions the views need.
  assert.deepEqual(pure.flatMap(file=>loaded(read('src/'+file)).filter(name=>name.startsWith('node:')).map(name=>`${file} loads ${name}`)),[]);
});

test('every child process started from src/ hides its Windows console (PLATFORM-003)',()=>{
  // These run on Linux only.
  const linux=new Set(['linux-job-cli.ts','platform/linux-job.ts']);
  const open=files.filter(file=>!linux.has(file)).flatMap(file=>{
    const text=read('src/'+file),aliases=[...text.matchAll(/\b(\w+)\s*=\s*promisify\(\s*(?:execFile|exec)\s*\)/g)].map(match=>match[1]!);
    // A call that takes its options from a variable is followed by review, not by this scan.
    return calls(text,['spawn','spawnSync','execFile','execFileSync','fork',...aliases].join('|'))
      .filter(({call})=>!/\bwindowsHide\b(?!\s*:\s*false)|[,({]\s*(?:\.\.\.)?(?:options|nativeAclOptions)\s*[,)}(]/.test(call)).map(({line,call})=>`src/${file}:${line} ${call.slice(0,140)}`);
  });
  assert.deepEqual(open,[],'pass windowsHide:true');
});

test('every read-only database connection waits for its lock (PLATFORM-006)',()=>{
  const open=files.filter(file=>file!=='platform/sqlite-read-only.ts').flatMap(file=>calls(read('src/'+file),'DatabaseSync')
    .filter(({call})=>/\breadOnly\b/.test(call)&&!/\btimeout\b/.test(call)).map(({line,call})=>`src/${file}:${line} ${call.slice(0,140)}`));
  assert.deepEqual(open,[],'open it with openReadOnlyDatabase');
});

test('every Temporal client connection goes around the proxy on this machine (PLATFORM-007)',()=>{
  const open=files.flatMap(file=>calls(read('src/'+file),'Connection\\.(?:connect|lazy)')
    .filter(({call})=>!/directAddress\(/.test(call)).map(({line,call})=>`src/${file}:${line} ${call.slice(0,140)}`));
  assert.deepEqual(open,[],'pass ...directAddress(address)');
});

test('only hosted CI, the hosted Developer and init push to a remote (PROJECT-004)',()=>{
  // A Git argument: not a CI event filter (`event:'push'`) or the name of a recorded step (`'push',true`).
  const pushing=files.filter(file=>/(?<![:=]\s*)['"]push['"]\s*(?:,\s*(?!true\b)|\])|['"]--push['"]\s*\]/.test(read('src/'+file)));
  assert.deepEqual(pushing,['agents/remote-writer.ts','checks/remote-ci.ts','init.ts'],'only these may publish; deliveries stay local');
});

test('only the project module talks to the ticket system (GLOBAL-007)',()=>{
  const talking=files.filter(file=>!file.startsWith('project/')&&/['"]boards['"]|\[\s*['"]issue['"]|\/issues[/?'`]|_apis\/wit\//.test(read('src/'+file)));
  assert.deepEqual(talking,[],'use openTracker, or the capture of a bound ticket');
});

test('only the CI provider interface opens a CI service (GLOBAL-008)',()=>{
  const opening=files.filter(file=>/\b(?:githubActionsCi|azurePipelinesCi)\(/.test(read('src/'+file).replace(/export function \w+/g,'')));
  assert.deepEqual(opening,['checks/hosted-ci.ts'],'ask hosted-ci.ts for the provider');
  const calling=files.filter(file=>/\/actions\/(?:runs|workflows|jobs)|_apis\/(?:build|pipelines)/.test(read('src/'+file)));
  assert.deepEqual(calling.filter(file=>!/^checks\/(?:github-actions|azure-pipelines)-ci\.ts$/.test(file)),[],'the provider makes the calls');
});

test('only the project identity reads a name from a project folder (PROJECT-005)',()=>{
  const named=files.filter(file=>/\bbasename\([^()]*\brepo\)/.test(read('src/'+file)));
  assert.deepEqual(named.sort(),['state/project-identity.ts']);
});

test('only one file records whether the team has the work of a ticket (WORK-015)',()=>{
  const writing=(text:string)=>/settlement|TicketShare/.test(text)&&/[{,]\s*share\s*[:,}]|\.share\s*(?:\?\?|\|\||&&)?=(?!=)|\[['"]share['"]\]|delete [\w!?.]+\.share\b|json_(?:set|insert|replace|remove|patch)\([^`]*settlement\.share/.test(text);
  assert.deepEqual(files.filter(file=>writing(read('src/'+file))),['work/shared-work.ts'],'call shareAtDelivery, shareTickets or releaseTickets');
  for(const text of ['{...settlement,share:{from}}','settlement.share=undefined','settlement.share ??= {from}','delete settlement.share',"json_set(document,'$.settlement.share',json(?))"])assert.ok(writing('settlement '+text),text);
  assert.ok(!writing('if(settlement.share===undefined||settlement?.share)'));
});

test('a damaged or repeated case block never reads as absent (CONTRACTS-001)',()=>{
  const block='```crucible-cases\n{"cases":[{"id":"a","text":"One"}]}\n```\n';
  assert.deepEqual(closedCaseBlock(block),[{id:'a',text:'One'}]);
  assert.equal(closedCaseBlock('No cases here.'),undefined);
  for(const damaged of [block+block,block.replace('"id"','id'),block.replace('"One"','""'),block.slice(0,-4),'~~~crucible-cases\n~~~\n'])
    assert.equal(closedCaseBlock(damaged),null,damaged);
});

test('only the wait for a free slot may call its failure benign (TEMPORAL-004)',()=>{
  const benign=files.filter(file=>/\bBENIGN\b|category\s*:/.test(read('src/'+file))&&file.startsWith('temporal/'));
  assert.deepEqual(benign,['temporal/goal-admission.ts'],'a benign failure is a normal wait, so nobody is told when it goes on for ever');
});

test('a record that running work reads is flushed before it can be found (TEMPORAL-005)',()=>{
  const reasons=new Map([
    ['runtime/machine-probe.ts','a cache, probed again'],
    ['runtime/worker-log.ts','a log'],
    ['checks/ci-export.ts','a scratch copy for one export'],
    ['agents/herdr-core-fixture.ts','a download for the tests'],
    ['contracts/engineering-skills.ts','a copy that is checked by its digest and made again'],
  ]);
  const area=/^(?:invocation-worker\.ts$|(?:temporal|work|agents|checks|contracts|project|state|runtime)\/)/;
  const writes=files.filter(file=>area.test(file)).flatMap(file=>calls(read('src/'+file),'writeFileSync|writeFile').map(call=>({file,...call})));
  // Under a temporary name, or only when the file does not exist yet: both are found, and taken as whole, by whoever comes next.
  const records=writes.filter(({call})=>/flag\s*:\s*'wx'/.test(call)||/^\w+\([^,]*(?:tmp|temp|staging|staged)/i.test(call));
  assert.ok(records.length>10,'the scan finds the records');
  const open=records.filter(({call})=>!/flush\s*:\s*true/.test(call));
  assert.deepEqual(open.filter(({file})=>!reasons.has(file)).map(({file,line,call})=>`src/${file}:${line} ${call.slice(0,140)}`),[],
    'after a loss of power the file exists and is empty: use publishInvocationArtifact or pass flush:true');
  assert.deepEqual([...reasons.keys()].filter(file=>!open.some(item=>item.file===file)),[],'an exemption that nothing needs any more');
});

test('a failure is never reported without its cause (PLATFORM-009)',()=>{
  // What this cannot see is left to review; `lostCauses` names it.
  const scripts=['scripts/activate.mjs','scripts/link-cli.mjs','scripts/update.mjs','deploy/temporal/compose-service.mjs'];
  const places=[...files.map(file=>'src/'+file),...scripts].flatMap(file=>lostCauses(read(file),file.endsWith('.ts')).map(({line,text})=>`${file}:${line} ${text}`));
  assert.deepEqual(places,[],'hand on what was caught or what the command said (commandFailure does), or say why not in a comment: Cause left out: <why>');
});

test('the search for lost causes sees each way to lose one, and accepts each way to keep it (PLATFORM-009)',()=>{
  const lost=(text:string)=>lostCauses(`async function report(){\n${text}\n}`).length;
  for(const text of [
    "if(!system.run('npm',args).ok)throw Error('Check registry access.');",
    "const result=run();if(!result.ok)throw Error('The build failed.');",
    "const result=run();if(!result.ok)throw Error(`The build failed. ${result.text}`);",
    "const result=spawnSync('git',[]);if(result.error||result.status!==0){tidy();throw Error('Git failed.');}",
    "const read=await ticket();if(!read.ok)return {finding:'The ticket could not be read.'};",
    "try{await connect();}catch{throw Error('No connection.');}",
    "try{await connect();}catch(error){await close();throw Error('No connection.');}",
    "try{await connect();}catch{return {ok:false,reason:`No connection to ${host}.`};}",
    "try{await jobs();}catch{gaps.push('The job list is missing.');}",
    "try{await jobs();}catch{cache.set(key,{problem:'Unreadable.'});}",
    "if(result.ok){use(result);}else throw Error('The build failed.');",
    "return result.ok?{ok:true}:{ok:false,reason:'The build failed.'};",
    "const result=run();if(result.status)throw Error('The build failed.');",
    "await connect().catch(()=>{throw Error('No connection.');});",
    "try{JSON.parse(await read());}catch{throw Error('Not JSON.');}",
  ])assert.equal(lost(text),1,text);
  for(const text of [
    "const result=run();if(!result.ok)throw Error(commandFailure('The build failed.',result));",
    "const result=run();if(!result.ok)throw Error('The build failed. '+result.error);",
    "const answer=await fetch(url);if(!answer.ok)throw Error(`The server answered ${answer.status}.`);",
    "try{await connect();}catch(error){throw Error('No connection.',{cause:error});}",
    "try{await connect();}catch(error){const why=String(error);throw Error('No connection: '+why);}",
    "try{await connect();}catch(error){if(error.code==='EEXIST')throw Error('Another one runs.');throw error;}",
    "try{await connect();}catch(error){if(signal.aborted)throw Error('Interrupted.');throw error;}",
    "try{await jobs();}catch(error){gaps.push('The job list is missing: '+error.message);}",
    "try{await jobs();}catch(error){log(error);answer('The page is unavailable for now.');}",
    "return result.ok?{ok:true}:{ok:false,reason:result.error};",
    "await connect().catch(error=>{throw Error('No connection: '+error.message);});",
    "try{value=JSON.parse(text);}catch{throw Error('The file is not JSON.');}",
    "// Cause left out: it holds a password.\ntry{await connect();}catch{throw Error('No connection.');}",
  ])assert.equal(lost(text),0,text);
  assert.equal(lost("// Cause left out:\ntry{await connect();}catch{throw Error('No connection.');}"),1,'the comment needs a reason');
});
