import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {captureInstructions,engineeringGuidance} from '../src/contracts/engineering-skills.ts';
import {GitDelivery} from '../src/project/git.ts';
import {mvpHookResponse,type MvpHookPolicy} from '../src/guard/mvp-hook.ts';
import {evaluateMvpHook} from './read-guard-fixture.ts';
import {CODEBASE_MEMORY_SERVER} from '../src/memory/codebase-memory.ts';
import {captureReadGrants} from '../src/guard/mvp-read-scope.ts';
import {attachWorkerJob,readProcessIdentity} from '../src/platform/windows-job.ts';


const state=mkdtempSync(join(tmpdir(),'hf-mvp-guard-'));
const codebaseMemoryProjectId=(workspace:string)=>`factory-worktree-${createHash('sha256').update(workspace.toLowerCase()).digest('hex').slice(0,16)}`;
const snapshot=captureInstructions(state);
mkdirSync(join(state,'src'));
mkdirSync(join(state,'reports'));
writeFileSync(join(state,'src','app.ts'),'fixture');
const policy=(mode:'review'|'change',allowedPaths:string[]|null=null):MvpHookPolicy=>({
 version:1,mode,cwd:state,invocation:'invocation-1',snapshot,allowedPaths
});

test('complete English upstream skill is pinned and supplied in captured guidance',()=>{
 const text=readFileSync(join(snapshot.directory,'vendor/stop-that-shit/skills/stop-that-shit/SKILL.md'),'utf8');
 assert.match(text,/## Follow the Stop Ladder/);
 assert.doesNotMatch(text,/\p{Script=Han}/u);
 // A profile without its own rules embeds the pinned text; the Orchestrator profile carries the planning contract's adapted scope rules.
 const prompt=engineeringGuidance('verifier',snapshot).prompt;
 assert.ok(prompt.includes(text));
 assert.match(prompt,/Pinned Stop That Shit skill/);
 const orchestrator=engineeringGuidance('intake',snapshot).prompt;
 assert.ok(!orchestrator.includes(text));
 assert.match(orchestrator,/## Scope\n\nCheck the plan once:/);
 // The Developer contract adapts the ladder; the pinned skill is its exact reference.
 const developer=engineeringGuidance('developer',snapshot).prompt;
 assert.match(developer,/Pinned Stop That Shit skill/);
 assert.ok(developer.includes(join(snapshot.directory,'vendor/stop-that-shit/skills/stop-that-shit/SKILL.md').replaceAll('\\','/')));
});

test('Copilot pre-tool hook rejects source edits under verifier mode and permits a read',()=>{
 const edit=evaluateMvpHook(policy('review'),'copilot',{toolName:'edit',toolArgs:JSON.stringify({path:'src/app.ts',new_string:'altered'})});
 assert.equal(edit.allowed,false);
 assert.equal((mvpHookResponse('copilot',edit) as any).permissionDecision,'deny');
 const view=evaluateMvpHook(policy('review'),'copilot',{toolName:'view',toolArgs:{path:'src/app.ts'}});
 assert.equal(view.allowed,true);
 const controlled=evaluateMvpHook(policy('review'),'copilot',{toolName:'factory_read_startup_observe',toolArgs:{}});
 assert.equal(controlled.allowed,true,'The bounded fixture must use the production-admitted read-only observation tool');
 assert.equal(evaluateMvpHook(policy('review'),'copilot',{toolName:'factory_startup_observe',toolArgs:{}}).allowed,false,
  'The fixture must not bypass read-only tool classification');
});

test('Codex apply_patch is denied in verifier mode and allowed for developer',()=>{
 const payload={hook_event_name:'PreToolUse',tool_name:'apply_patch',tool_input:{patch:'*** Begin Patch\n*** Update File: src/app.ts\n@@\n-old\n+new\n*** End Patch'}};
 const review=evaluateMvpHook(policy('review'),'codex',payload);
 assert.equal(review.allowed,false);
 assert.equal((mvpHookResponse('codex',review) as any).hookSpecificOutput.permissionDecision,'deny');
 assert.equal(evaluateMvpHook(policy('change'),'codex',payload).allowed,true);
});

test('native command-shaped patches retain Developer path scope and Verifier read-only policy',()=>{
 const patch='*** Begin Patch\n*** Add File: src/allowed.ts\n+probe\n*** End Patch';
 const payload={hook_event_name:'PreToolUse',tool_name:'apply_patch',tool_input:{command:patch}};
 assert.equal(evaluateMvpHook(policy('change',['src/allowed.ts']),'codex',payload).allowed,true);
 assert.equal(evaluateMvpHook(policy('change',['src/other.ts']),'codex',payload).allowed,false);
 assert.equal(evaluateMvpHook(policy('review'),'codex',payload).allowed,false);
 for(const tool_input of [{command:'echo arbitrary shell'}, {command:42},{command:patch,patch},{command:patch,patch:patch.replace('allowed','different')},
  {command:patch,extra:'unqualified'},{command:patch+'\ntrailing command'}]){
  assert.equal(evaluateMvpHook(policy('change'),'codex',{...payload,tool_input}).allowed,false,'Only the exact native patch envelope is recognized');
 }
 const outside=patch.replace('src/allowed.ts','../outside.ts');
 assert.equal(evaluateMvpHook(policy('change'),'codex',{...payload,tool_input:{command:outside}}).allowed,false);
});

test('explicit allowed file boundaries apply to developer edits',()=>{
 assert.equal(evaluateMvpHook(policy('change',['src/allowed.ts']),'copilot',{
  toolName:'edit',toolArgs:{path:'src/allowed.ts'}}).allowed,true);
 assert.equal(evaluateMvpHook(policy('change',['src/allowed.ts']),'copilot',{
  toolName:'edit',toolArgs:{path:'src/other.ts'}}).allowed,false);
});

test('raw scripts are denied even when the project configures them as checks',()=>{
 const review=policy('review');
 assert.equal(evaluateMvpHook(review,'copilot',{toolName:'powershell',toolArgs:{command:'Remove-Item src/app.ts'}}).allowed,false);
 assert.equal(evaluateMvpHook(review,'copilot',{toolName:'powershell',toolArgs:{command:'npm test'}}).allowed,false);
 review.checks=['npm test'];
 assert.equal(evaluateMvpHook(review,'copilot',{toolName:'powershell',toolArgs:{command:'npm test'}}).allowed,false);
 assert.equal(evaluateMvpHook(review,'copilot',{toolName:'powershell',toolArgs:{command:'npm test; Remove-Item src/app.ts'}}).allowed,false);
});

test('Codebase Memory read tools require the pinned server, project and workspace while graph query stays denied',()=>{
 const root=join(state,'worktree'),memory={server:CODEBASE_MEMORY_SERVER,project:codebaseMemoryProjectId(root),
  executable:join(state,'codebase-memory-mcp.exe'),workspace:root,cache:join(state,'cache'),runtime:join(state,'runtime'),providerArgs:['--additional-mcp-config=bound']};
 const bound=Object.assign({...policy('review'),cwd:root},{codebaseMemory:memory});
 for(const tool of ['index_status','check_index_coverage','search_graph','trace_path']){
  assert.equal(evaluateMvpHook(bound,'copilot',{toolName:`${CODEBASE_MEMORY_SERVER}-${tool}`,toolArgs:{project:memory.project}}).allowed,true,`${tool} is a known structural read`);
  assert.equal(evaluateMvpHook(bound,'codex',{hook_event_name:'PreToolUse',tool_name:`mcp__${CODEBASE_MEMORY_SERVER}__${tool}`,
   tool_input:{project:memory.project}}).allowed,true,`${tool} is admitted through the Codex host seam`);
 }
 assert.equal(evaluateMvpHook(bound,'copilot',{toolName:`${CODEBASE_MEMORY_SERVER}-search_graph`,toolArgs:{project:memory.project,unrecognized:true}}).allowed,false,
  'Structural reads reject arguments absent from the pinned tool contract');
 assert.equal(evaluateMvpHook(bound,'copilot',{toolName:`${CODEBASE_MEMORY_SERVER}-search_graph`,toolArgs:{project:'another-project'}}).allowed,false);
 assert.equal(evaluateMvpHook(bound,'copilot',{toolName:`other_server-search_graph`,toolArgs:{project:memory.project}}).allowed,false);
 assert.equal(evaluateMvpHook(bound,'copilot',{toolName:`${CODEBASE_MEMORY_SERVER}-query_graph`,toolArgs:{project:memory.project,query:'MATCH (n) RETURN n'}}).allowed,false,
  'Do not admit arbitrary graph query text');
 assert.equal(evaluateMvpHook(policy('review'),'copilot',{toolName:`${CODEBASE_MEMORY_SERVER}-search_graph`,toolArgs:{project:memory.project}}).allowed,false,
  'A Codebase Memory tool call without a launch binding remains denied');
 assert.equal(evaluateMvpHook(Object.assign({...policy('change'),cwd:root}),'copilot',
  {toolName:`${CODEBASE_MEMORY_SERVER}-search_graph`,toolArgs:{project:memory.project}}).allowed,false,
  'An unbound Codebase Memory read remains denied in change mode');
 assert.equal(evaluateMvpHook(Object.assign({...policy('change'),cwd:root},{codebaseMemory:memory}),'copilot',
  {toolName:`${CODEBASE_MEMORY_SERVER}-query_graph`,toolArgs:{project:memory.project,query:'MATCH (n) RETURN n'}}).allowed,false,
  'Unbound and non-allowlisted Codebase Memory tools stay denied in change mode too');
 assert.equal(evaluateMvpHook(Object.assign({...policy('change'),cwd:root},{codebaseMemory:memory}),'copilot',
  {toolName:`${CODEBASE_MEMORY_SERVER}-delete_project`,toolArgs:{project:memory.project}}).allowed,false,
  'Unknown Codebase Memory tools stay denied in change mode too');
});

test('Codebase Memory snippet, architecture and text reads use bounded arguments on every worker',()=>{
 const root=join(state,'worktree'),project=codebaseMemoryProjectId(root),memory={server:CODEBASE_MEMORY_SERVER,project,
  executable:join(state,'cbm.exe'),workspace:root,cache:join(state,'cache'),runtime:join(state,'runtime'),providerArgs:['--bound']};
 for(const provider of ['claude','codex','copilot'] as const){
  const bound={...policy('review'),cwd:root,codeOnlyReview:true as const,codebaseMemory:memory};
  const call=(tool:string,args:Record<string,unknown>)=>evaluateMvpHook(bound,provider,provider==='copilot'
   ?{toolName:CODEBASE_MEMORY_SERVER+'-'+tool,toolArgs:JSON.stringify(args)}
   :{hook_event_name:'PreToolUse',tool_name:'mcp__'+CODEBASE_MEMORY_SERVER+'__'+tool,tool_input:args}).allowed;
  for(const [tool,args] of [
   ['get_code_snippet',{qualified_name:'project.src.Example',start_line:2,max_lines:20}],
   ['get_architecture',{aspects:['overview']}],
   ['search_code',{pattern:'Example',limit:10}],
   ['search_graph',{name_pattern:'Example',label:'Class',file_pattern:'src/.*'}],
  ] as const){
   assert.equal(call(tool,{project,...args}),true,provider+' '+tool);
   assert.equal(call(tool,{...args,project:'other'}),false);
   assert.equal(call(tool,{project,...args,repo_path:'elsewhere'}),false);
  }
  assert.equal(call('get_code_snippet',{project,qualified_name:'Example',max_lines:501}),false);
  assert.equal(call('get_architecture',{project,aspects:['all']}),false);
  assert.equal(call('search_code',{project,pattern:{foreign:true}}),false);
  assert.equal(call('search_code',{project,pattern:'Example',path_filter:'../other'}),false);
  assert.equal(call('index_repository',{repo_path:root,name:project,status:true}),false);
 }
});

test('a worker cannot index even its own worktree',()=>{
 const root=join(state,'worktree'),project=codebaseMemoryProjectId(root);
 const bound={...policy('change'),cwd:root,codebaseMemory:{server:CODEBASE_MEMORY_SERVER,project,
  executable:join(state,'cbm.exe'),workspace:root,cache:join(state,'cache'),runtime:join(state,'runtime'),providerArgs:['--bound']}};
 for(const option of [{async:true},{status:true}])assert.equal(evaluateMvpHook(bound,'copilot',
  {toolName:CODEBASE_MEMORY_SERVER+'-index_repository',toolArgs:{repo_path:root,name:project,...option}}).allowed,false);
});

test('PowerShell guard accepts Git inspection when each command is a scoped read',async()=>{
 const git=new GitDelivery();
 await git.command(state,'init','-b','main');
 await git.command(state,'-c','user.name=Fixture','-c','user.email=test@example.com','commit','--allow-empty','-m','base');
 const review={...policy('review'),git:{branch:'main'}};
 assert.equal(evaluateMvpHook(review,'copilot',{toolName:'powershell',toolArgs:{command:'git rev-parse HEAD'}}).allowed,true);
 assert.equal(evaluateMvpHook(review,'copilot',{toolName:'powershell',toolArgs:{command:'git status --short'}}).allowed,true);
 assert.equal(evaluateMvpHook(review,'copilot',{toolName:'powershell',toolArgs:{command:'git rev-parse HEAD; git status --short'}}).allowed,true);
 assert.equal(evaluateMvpHook(review,'copilot',{toolName:'powershell',toolArgs:{command:'git rev-parse HEAD & Set-Content marker.txt x'}}).allowed,false);
});

test('malformed payloads do not grant authority',()=>{
 assert.equal(evaluateMvpHook(policy('review'),'copilot',{toolName:'edit',toolArgs:'{broken json'}).allowed,false);
 assert.equal(evaluateMvpHook(policy('review'),'codex',{hook_event_name:'PostToolUse',tool_name:'Bash',tool_input:{command:'rm app.ts'}}).allowed,false);
 const read={toolName:'view',toolArgs:JSON.stringify({path:'src/app.ts'})};
 for(const damaged of [{version:2},{mode:'any'},{cwd:''},{invocation:''},{snapshot:undefined},{allowedPaths:'src'}])
  assert.equal(evaluateMvpHook({...policy('change'),...damaged} as never,'copilot',read).allowed,false,JSON.stringify(damaged));
});

test('native raw patches retain change authority and review/file boundaries',()=>{
 const patch='*** Begin Patch\n*** Update File: src/app.ts\n@@\n-old\n+new\n*** End Patch';
 for(const provider of ['copilot','codex'] as const){
  const input=provider==='copilot'?{toolName:'apply_patch',toolArgs:patch}
   :{hook_event_name:'PreToolUse',tool_name:'apply_patch',tool_input:patch};
  assert.equal(evaluateMvpHook(policy('change'),provider,input).allowed,true);
  assert.equal(evaluateMvpHook(policy('review'),provider,input).allowed,false);
  assert.equal(evaluateMvpHook({...policy('change'),mode:'answer'},provider,input).allowed,false);
  assert.equal(evaluateMvpHook(policy('change',['src/other.ts']),provider,input).allowed,false);
  assert.equal(evaluateMvpHook(policy('change',['src/app.ts']),provider,input).allowed,true);
 }
});


test('result reports can be written in the assigned artifact directory, not source',()=>{
 const review=policy('review');
 review.artifactDirectory=join(state,'reports');
 const report=evaluateMvpHook(review,'copilot',{toolName:'create',
  toolArgs:{path:join(review.artifactDirectory,'result.md')}});
 assert.equal(report.allowed,true);
 const escaped=evaluateMvpHook(review,'copilot',{toolName:'create',
  toolArgs:{path:join(review.artifactDirectory,'..','src','app.ts')}});
 assert.equal(escaped.allowed,false);
 const source=evaluateMvpHook(review,'copilot',{toolName:'edit',toolArgs:{path:'src/app.ts'}});
 assert.equal(source.allowed,false);
});

test('a prototype Developer writes and reads throwaway code only in its artifact directory',()=>{
 const scratch=mkdtempSync(join(tmpdir(),'hf-prototype-scratch-'));
 writeFileSync(join(scratch,'bench.js'),'fixture');
 const change={...policy('change'),artifactDirectory:scratch,
  readGrants:captureReadGrants(state,state,snapshot.directory,process.execPath,{directories:[scratch]})};
 for(const toolName of ['create','edit'])
  assert.equal(evaluateMvpHook(change,'copilot',{toolName,toolArgs:{path:join(scratch,'bench.js')}}).allowed,true,toolName);
 assert.equal(evaluateMvpHook(change,'claude',{hook_event_name:'PreToolUse',tool_name:'Write',
  tool_input:{file_path:join(scratch,'proto','stream.js'),content:'x'}}).allowed,true);
 assert.equal(evaluateMvpHook(change,'claude',{hook_event_name:'PreToolUse',tool_name:'Read',
  tool_input:{file_path:join(scratch,'bench.js')}}).allowed,true);
 assert.equal(evaluateMvpHook(change,'copilot',{toolName:'create',toolArgs:{path:join(scratch,'..','elsewhere.js')}}).allowed,false);
 // Without the grant, a change-mode Developer still cannot write outside its worktree.
 assert.equal(evaluateMvpHook(policy('change'),'copilot',{toolName:'create',toolArgs:{path:join(scratch,'bench.js')}}).allowed,false);
 assert.equal(evaluateMvpHook(change,'copilot',{toolName:'edit',toolArgs:{path:'src/app.ts'}}).allowed,true);
 // The grant names files, not Git metadata, answer turns or shell writes.
 assert.equal(evaluateMvpHook(change,'copilot',{toolName:'create',toolArgs:{path:join(scratch,'.git','config')}}).allowed,false);
 assert.equal(evaluateMvpHook({...change,mode:'answer'},'copilot',{toolName:'create',toolArgs:{path:join(scratch,'bench.js')}}).allowed,false);
 assert.equal(evaluateMvpHook(change,'claude',{hook_event_name:'PreToolUse',tool_name:'Bash',
  tool_input:{command:`mkdir -p ${join(scratch,'x')}`}}).allowed,false);
});

test('authorized editing tools share the owned workspace boundary',()=>{
 const change=policy('change');
 for(const file of ['../outside.ts',join(state,'..','outside.ts')]){
  for(const toolName of ['edit','create','write']){
   assert.equal(evaluateMvpHook(change,'copilot',{toolName,toolArgs:{path:file}}).allowed,false);
  }
  const patch=`*** Begin Patch\n*** Add File: ${file}\n+data\n*** End Patch`;
  assert.equal(evaluateMvpHook(change,'copilot',{toolName:'apply_patch',toolArgs:patch}).allowed,false);
 }
 for(const toolName of ['edit','create','write']){
  assert.equal(evaluateMvpHook(change,'copilot',{toolName,toolArgs:{path:'inside.ts'}}).allowed,true);
 }
 const locked=policy('change',['inside.ts']);
 assert.equal(evaluateMvpHook(locked,'copilot',{toolName:'powershell',toolArgs:{command:"[IO.File]::WriteAllText('../outside.ts','data')"}}).allowed,false);
 assert.equal(evaluateMvpHook(change,'copilot',{cwd:join(state,'..'),toolName:'edit',toolArgs:{path:'../outside.ts'}}).allowed,false);
 assert.equal(evaluateMvpHook(change,'copilot',{toolName:'write',toolArgs:{path:'.git'}}).allowed,false);
});

test('a worker in any role can stop the commands it started, and gains nothing else',()=>{
 // Claude Code 2.1 defers TaskStop until ToolSearch loads it; Copilot 1.0 names the shell of a command that outlasts its wait.
 // Codex asks no hook when it polls or ends its own command.
 const own=[['claude','ToolSearch',{query:'select:TaskStop',max_results:1}],['claude','TaskStop',{task_id:'biqxqavvh'}],
  ...['bash','powershell'].flatMap(shell=>[['copilot','read_'+shell,{shellId:'1',delay:30}],['copilot','stop_'+shell,{shellId:'1'}]] as const)] as const;
 const other=[['claude','Monitor',{command:'npm test'}],['claude','SendMessage',{to:'peer',message:'stop'}],['claude','CronCreate',{}],['claude','WebFetch',{url:'https://example.com'}],
  ['copilot','write_bash',{shellId:'1',input:'npm test{enter}'}],['copilot','write_powershell',{shellId:'1',input:'npm test{enter}'}],['codex','TaskStop',{task_id:'1'}]] as const;
 const event=(provider:'claude'|'copilot'|'codex',name:string,args:object)=>provider==='copilot'?{toolName:name,toolArgs:args}:
  {hook_event_name:'PreToolUse',tool_name:name,tool_input:args};
 for(const role of [policy('change'),{...policy('review'),mode:'answer' as const},policy('review'),{...policy('review'),codeOnlyReview:true as const}]){
  const label=role.mode+(role.codeOnlyReview?' (Verifier)':'');
  for(const [provider,name,args] of own)assert.equal(evaluateMvpHook(role,provider,event(provider,name,args)).allowed,true,`${label}: ${name}`);
  for(const [provider,name,args] of other)assert.equal(evaluateMvpHook(role,provider,event(provider,name,args)).allowed,false,`${label}: ${name}`);
 }
});

test('a worker stops no processes by name, through a search or by an ID that is not its own',async t=>{
 // A real process in the worker's job, and this test as a process of someone else.
 const worker=randomUUID(),child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
 t.after(async()=>{if(child.exitCode===null&&child.kill('SIGKILL'))await once(child,'exit');});
 const identity=readProcessIdentity(child.pid!);assert.ok(identity);attachWorkerJob(worker,child.pid!,identity);
 const own=child.pid!,other=process.pid,gone=0x7fffffff;
 const refused:Record<string,string[]>={
  Bash:['pkill -f "page.test.mjs"','cd web && pkill -9 node','npm test; pkill -f vite || true','killall node','sudo -n /usr/bin/pkill node','timeout 5 pkill node','if pkill node; then echo done; fi',
   'fuser -k 3000/tcp','kill $(pgrep -f vite)','kill -9 "$(lsof -ti :3000)"','kill `pidof node`','pgrep -f vite | xargs -r kill -9','ps aux 2>&1 | grep vite | awk \'{print $2}\' |\n xargs kill',
   'PID=$(pgrep -f vite); kill $PID','for pid in $(pgrep -f vite); do kill $pid; done','bash -c "pkill -f vite"','taskkill //F //IM node.exe','taskkill -F -IM node.exe',
   'pgrep -f vite | while read -r pid; do kill $pid; done','powershell -Command "Stop-Process -Name node -Force"','cmd /c "taskkill /IM node.exe /F"',
   `taskkill //F //PID ${other}`,`powershell -Command "Stop-Process -Id ${other} -Force"`,
   'MSYS_NO_PATHCONV=1 taskkill /F /IM node.exe','env CI=1 pkill node','powershell -NoProfile -Command Stop-Process -Name node','tasklist | grep node | awk \'{print $2}\' | xargs -n1 taskkill //F //PID'],
  PowerShell:['Stop-Process -Name node -Force','stop-process -ProcessName "node"','Get-Process node | Stop-Process -Force','Get-Process node | ForEach-Object { Stop-Process -Id $_.Id }',
   '$p = Get-Process node; $p | Stop-Process','foreach ($p in Get-Process node) { Stop-Process -Id $p.Id }','Stop-Process -Id (Get-NetTCPConnection -LocalPort 3000).OwningProcess',
   'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like "*vite*" } | % { Stop-Process -Id $_.ProcessId -Force }','taskkill.exe /F /IM node.exe','taskkill /FI "IMAGENAME eq node.exe" /F',
   `Stop-Process -Id ${other}`,`Stop-Process ${own},${other} -Force`,`kill ${other}`,`taskkill /PID ${other} /T /F`,`Get-Process -Id ${other} | Stop-Process`],
 };
 const left:Record<string,string[]>={
  Bash:[`kill ${own}`,`kill -9 ${own} ${gone}`,`kill -s TERM ${own} 2>&1`,`kill -n 9 ${own}`,`kill -0 ${other}`,'kill -9 "$PID"','kill -1 "$PID"','node server.js & PID=$!; sleep 1; ss -ltn | grep 3000; kill $PID','kill $(cat server.pid)','kill $(jobs -p)','pkill -P $$',
   `kill ${own}; ps aux | grep vite`,'pgrep -fl vite','lsof -i :3000','grep -rn "pkill" src','grep -rn pkill src | head','git commit -m "Stop using pkill; killall too"','echo "kill $PID"','rg \'taskkill /IM\' docs'],
  PowerShell:[`Stop-Process -Id ${own} -PassThru`,'Stop-Process -Id $server.Id','Get-Process node',`Get-Process -Id ${other}`,`Get-Process -Id ${own} | Stop-Process -Force`,
   'if (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { Stop-Process -Id $p.Id -Force }','Get-Process -Id $p.Id -ErrorAction SilentlyContinue | Stop-Process -Force',`taskkill /PID ${own} /T /F`,'Select-String -Pattern "Stop-Process -Name" -Path docs/*.md'],
 };
 // Its parent is gone and it is in no job, but it runs in the assigned worktree.
 if(process.platform==='linux'){
  const orphan=Number(execFileSync('sh',['-c','sleep 60 >/dev/null 2>&1 & echo $!'],{cwd:state,encoding:'utf8'}));
  t.after(()=>process.kill(orphan));
  left.Bash!.push(`kill ${orphan}`);
 }
 // Git Bash on Windows numbers its processes itself, so there the guard cannot look up what `kill` takes.
 if(process.platform==='win32')left.Bash!.push(`kill ${other}`);
 else refused.Bash!.push(`kill ${other}`,`LC_ALL=C kill ${other}`,`kill --signal=TERM ${other}`,`kill -9 ${own} ${other}`,`kill -- -${other}`,'kill -9 -1',`echo stop; kill -TERM ${other} 2>/dev/null`);
 for(const role of [policy('change'),{...policy('review'),mode:'answer' as const},policy('review'),{...policy('review'),codeOnlyReview:true as const}])for(const tool of ['Bash','PowerShell']){
  const run=(command:string)=>evaluateMvpHook({...role,invocation:worker},'claude',{hook_event_name:'PreToolUse',tool_name:tool,tool_input:{command}});
  for(const command of refused[tool]!){const result=run(command);assert.equal(result.allowed,false,command);assert.match(result.reason!,/other tickets/,command);}
  for(const command of left[tool]!)assert.doesNotMatch(run(command).reason??'',/other tickets/,command);
 }
 for(const [provider,event] of [['codex',{hook_event_name:'PreToolUse',tool_name:'exec_command',tool_input:{cmd:'pkill node'}}],['copilot',{toolName:'powershell',toolArgs:{command:'Stop-Process -Name node'}}]] as const)
  assert.match(evaluateMvpHook(policy('change'),provider,event).reason!,/other tickets/);
});

test('developer session tools can collect their agents without granting a generic file reader',()=>{
 for(const [provider,tool] of [['copilot','read_agent'],['codex','collaborationlist_agents'],['claude','TaskOutput']] as const){
  const event=(name:string)=>provider==='copilot'?{toolName:name,toolArgs:{}}:
   {hook_event_name:'PreToolUse',tool_name:name,tool_input:{}};
  assert.equal(evaluateMvpHook(policy('change'),provider,event(tool)).allowed,true);
  assert.equal(evaluateMvpHook({...policy('review'),codeOnlyReview:true},provider,event(tool)).allowed,false);
  assert.equal(evaluateMvpHook(policy('change'),provider,event('mcp__other__read_file')).allowed,false);
 }
});
