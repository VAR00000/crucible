// Runs the public Windows CI for one private commit from a development container
// (such as a Claude Code cloud session) that has no Runner:
//
//   node scripts/cloud-ci-export.ts [--hotfix | --now] [--title "<text>"] <commit> [<base>]
//
// <base> defaults to origin/main. The export uses the same path as the Runner's
// configured CI check (src/checks/remote-ci.ts): it scans with the private deny-list
// (~/.crucible/public-denylist.txt, required), pushes a scrubbed commit to a fresh
// temporary branch on the public repository, waits for ci.yml and prints the
// result as JSON. The export code runs from a separate copy of this checkout, and
// that copy's configuration names this checkout as its self-target, because
// Crucible refuses to export a checkout it runs from.
//
// The public CI cannot run the tests that .publish-exclude leaves out, nor follow links in the private documents,
// so those tests run here first, and a failure stops the export. So does the test of the workflow, which comes from the base there.
//
// --title is the title of the run in the public list, for example "Release 1.8.3". Without it, that is the subject of the
// first commit of the change. It is scanned like the files. Name no security hole in it before the fix is released.
//
// Full runs wait in one line on GitHub (the concurrency group of ci.yml), so this can wait for a run that started earlier.
// --now goes past the line. Use it only to repeat a corrected test file, which needs few machines.
//
// --hotfix puts the export in the hotfix lane (scripts/ci-hotfix-lane.ts): it first cancels the other
// candidate runs on the public repository, so its jobs get the account's runners at once. A normal
// export whose run was cancelled that way waits for the hotfix, reruns its cancelled jobs and
// reports that result. Runner CI checks are never cancelled. Use --hotfix only for a fix the owner needs released urgently.
//
// A part that fails is printed as soon as it ends, so that its correction can start before the run is over.
//
// The code scan of the same commit (security.yml) is over long before; when it failed, the export fails too.
//
// Exit codes: 0 the CI run passed, 1 it, the code scan or a private test failed or could not run, 2 usage error.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {shardResults} from '../.github/scripts/reuse-passed-ci.mjs';
import {newFailures,runTitle} from './ci-run-report.ts';
import {codeScanOfRun} from './code-scan-findings.mjs';
import {isPublishedPath,parsePublishExclusions,publishExcludeFile} from './public-scan.mjs';
import {cancelledForHotfix,clearLaneForHotfix,cloudPrefix,hotfixPrefix,nowPrefix,resumeAfterHotfix,type LaneApi} from './ci-hotfix-lane.ts';

const repo=fileURLToPath(new URL('..',import.meta.url)).replace(/\/$/,'');
const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
const usage=()=>{console.error('Usage: node scripts/cloud-ci-export.ts [--hotfix | --now] [--title "<text>"] <commit> [<base>]');process.exit(2);};
const {values:{hotfix=false,now=false,title},positionals:[commitArg,baseArg]}=(()=>{
  try{return parseArgs({allowPositionals:true,options:{hotfix:{type:'boolean'},now:{type:'boolean'},title:{type:'string'}}});}
  catch{return usage();}
})();
if(!commitArg||hotfix&&now)usage();
if(!existsSync(join(homedir(),'.crucible','public-denylist.txt'))){
  console.error('Missing ~/.crucible/public-denylist.txt: the export refuses to scan without the private deny-list.');
  process.exit(2);
}
const candidate=git('rev-parse','--verify',commitArg+'^{commit}');
const base=git('rev-parse','--verify',(baseArg??'origin/main')+'^{commit}');

const started=Date.now();
const work=mkdtempSync(join(tmpdir(),'crucible-ci-export-'));
const runner=join(work,'runner'),worktree=join(work,'candidate'),appData=join(work,'appdata'),state=join(work,'state');
mkdirSync(runner);mkdirSync(join(appData,'crucible'),{recursive:true});mkdirSync(join(state,'evidence'),{recursive:true});
execFileSync('sh',['-c','git archive HEAD | tar -x -C "$1"','sh',runner],{cwd:repo,stdio:'inherit'});
symlinkSync(join(repo,'node_modules'),join(runner,'node_modules'));
writeFileSync(join(appData,'crucible','config.json'),JSON.stringify({version:1,selfTarget:repo}));
git('worktree','add','--detach',worktree,candidate);
process.env.LOCALAPPDATA=appData;
/** Run the private tests on the candidate's own tree, where the harness finds its Git repository and this checkout's packages. */
function privateTests(){
  const tree=join(work,'private'),paths=new Set(git('ls-tree','-r','--name-only',candidate).split('\n'));
  const excluded=parsePublishExclusions(paths.has(publishExcludeFile)?git('show',`${candidate}:${publishExcludeFile}`):'');
  const tests=[...paths].filter(path=>['test/docs.test.ts','test/ci-linux-install.test.ts'].includes(path)||/^test\/.*\.test\.(?:ts|mjs)$/.test(path)&&!isPublishedPath(path,excluded));
  if(!tests.length)return;
  git('worktree','add','--detach',tree,candidate);
  try{
    // A copy, because the harness refuses packages that resolve into another checkout.
    execFileSync('cp',['-R',join(repo,'node_modules'),join(tree,'node_modules')]);
    // Standard output holds only the result, so the test report goes to standard error.
    execFileSync(process.execPath,['test/run-tests.ts',...tests],{cwd:tree,stdio:['ignore',2,2]});
  }finally{git('worktree','remove','--force',tree);}
}
const publicRepository='VAR00000/crucible';
const laneApi:LaneApi=(method,path)=>{
  const output=execFileSync('gh',['api','-X',method,`repos/${publicRepository}/${path}`],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  return output.trim()?JSON.parse(output):{};
};

try{
  privateTests();
  if(hotfix)clearLaneForHotfix(laneApi);
  const import_=(path:string)=>import(pathToFileURL(join(runner,path)).href);
  const {FactoryStore}=await import_('src/store.ts');
  const {remoteCi}=await import_('src/checks/remote-ci.ts');
  const {githubActionsCi}=await import_('src/checks/github-actions-ci.ts');
  const database=join(state,'factory.sqlite');
  new FactoryStore(database).close();
  // A fresh prefix per export: a sandbox that cannot delete refs leaves earlier branches behind,
  // and the public CI branch cleanup workflow removes them.
  const check={kind:'ci',name:'Public GitHub build',provider:'github-actions',branchPrefix:`${hotfix?hotfixPrefix:now?nowPrefix:cloudPrefix}${randomUUID().slice(0,8)}`,
    workflow:'ci.yml',timeoutMs:4*3600_000,export:{repository:publicRepository,base:'main',author:'Crucible CI <ci@example.invalid>'}};
  const request={check,repo,target:'main',cwd:worktree,candidate,base,state:database,directory:join(state,'evidence'),
    policyHash:'manual',identity:randomUUID(),title:runTitle(git,base,candidate,title)};
  console.error('Title: '+request.title);
  const told=new Set<number>();
  let reporting:NodeJS.Timeout|undefined;
  const log=(job:number)=>{
    const read=(...flags:string[])=>execFileSync('gh',['api',`repos/${publicRepository}/actions/jobs/${job}/logs`,...flags],
      {encoding:'utf8',maxBuffer:256*1024*1024,stdio:['ignore','pipe','ignore']});
    // A newer gh refuses a log with color codes without the flag, and an older one does not know it.
    try{return read('--allow-escape-sequences');}catch{return read();}
  };
  const report=(run:{id?:unknown;url?:string})=>{
    console.error('Run:',run?.url??JSON.stringify(run));
    reporting??=setInterval(()=>{
      try{for(const line of newFailures(laneApi,log,shardResults,Number(run.id),told))console.error(line);}
      catch{/* The next look may work, and the result at the end never depends on this. */}
    },60_000);
  };
  const result=await remoteCi(githubActionsCi()).runExport(request,Date.now()+check.timeoutMs,new AbortController().signal,
    report,(wait:unknown)=>console.error('Waiting:',JSON.stringify(wait))).finally(()=>clearInterval(reporting));
  console.log(JSON.stringify(result,null,1));
  // The Runner reports a passed run as unavailable while its temporary branch remains. A sandbox that
  // cannot delete refs always leaves it, so judge the run itself; the public cleanup workflow removes it.
  let passed=result.status==='passed'||result.status==='unavailable'&&result.conclusion==='success'&&result.run?.github?.conclusion==='success';
  if(passed&&result.status!=='passed')console.error('CI passed. '+(result.reason??''));
  const runId=Number(result.run?.id);
  const clock={now:Date.now,sleep:(ms:number)=>{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);}};
  if(!passed&&!hotfix&&Number.isSafeInteger(runId)&&cancelledForHotfix(laneApi,runId,clock)){
    const conclusion=resumeAfterHotfix(laneApi,runId,started+check.timeoutMs,clock);
    console.log(JSON.stringify({status:conclusion==='success'?'passed':'failed',conclusion,run:result.run,resumedAfterHotfix:true},null,1));
    passed=conclusion==='success';
  }
  if(passed){
    const scan=codeScanOfRun(laneApi,runId);
    if(scan.failed)passed=false;
    if(scan.note)console.error('CI passed. '+scan.note);
  }
  process.exitCode=passed?0:1;
}finally{
  git('worktree','remove','--force',worktree);
}
