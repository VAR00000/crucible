// Runs the public Windows CI for one private commit from a development container
// (such as a Claude Code cloud session) that has no Runner:
//
//   node scripts/cloud-ci-export.ts <commit> [<base>]
//
// <base> defaults to origin/main. The export uses the same path as the Runner's
// configured CI check (src/remote-ci.ts): it scans with the private deny-list
// (~/.crucible/public-denylist.txt, required), pushes a scrubbed commit to a fresh
// temporary branch on the public repository, waits for ci.yml and prints the
// result as JSON. The export code runs from a separate copy of this checkout, and
// that copy's configuration names this checkout as its self-target, because
// Crucible refuses to export a checkout it runs from.
//
// Exit codes: 0 the CI run passed, 1 it failed or could not run, 2 usage error.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,symlinkSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const repo=fileURLToPath(new URL('..',import.meta.url)).replace(/\/$/,'');
const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
const [commitArg,baseArg]=process.argv.slice(2);
if(!commitArg){console.error('Usage: node scripts/cloud-ci-export.ts <commit> [<base>]');process.exit(2);}
if(!existsSync(join(homedir(),'.crucible','public-denylist.txt'))){
  console.error('Missing ~/.crucible/public-denylist.txt: the export refuses to scan without the private deny-list.');
  process.exit(2);
}
const candidate=git('rev-parse','--verify',commitArg+'^{commit}');
const base=git('rev-parse','--verify',(baseArg??'origin/main')+'^{commit}');

const work=mkdtempSync(join(tmpdir(),'crucible-ci-export-'));
const runner=join(work,'runner'),worktree=join(work,'candidate'),appData=join(work,'appdata'),state=join(work,'state');
mkdirSync(runner);mkdirSync(join(appData,'crucible'),{recursive:true});mkdirSync(join(state,'evidence'),{recursive:true});
execFileSync('sh',['-c','git archive HEAD | tar -x -C "$1"','sh',runner],{cwd:repo,stdio:'inherit'});
symlinkSync(join(repo,'node_modules'),join(runner,'node_modules'));
writeFileSync(join(appData,'crucible','config.json'),JSON.stringify({version:1,selfTarget:repo}));
git('worktree','add','--detach',worktree,candidate);
process.env.LOCALAPPDATA=appData;

try{
  const import_=(path:string)=>import(pathToFileURL(join(runner,path)).href);
  const {FactoryStore}=await import_('src/store.ts');
  const {remoteCi}=await import_('src/remote-ci.ts');
  const {githubActionsCi}=await import_('src/github-actions-ci.ts');
  const database=join(state,'factory.sqlite');
  new FactoryStore(database).close();
  // A fresh prefix per export: a sandbox that cannot delete refs leaves earlier branches behind,
  // and the public CI branch cleanup workflow removes them.
  const check={kind:'ci',name:'Public GitHub build',provider:'github-actions',branchPrefix:`crucible/ci/cloud-${randomUUID().slice(0,8)}`,
    workflow:'ci.yml',timeoutMs:4*3600_000,export:{repository:'VAR00000/crucible',base:'main',author:'Crucible CI <ci@example.invalid>'}};
  const request={check,repo,target:'main',cwd:worktree,candidate,base,state:database,directory:join(state,'evidence'),
    policyHash:'manual',identity:randomUUID()};
  const result=await remoteCi(githubActionsCi()).runExport(request,Date.now()+check.timeoutMs,new AbortController().signal,
    (run:{url?:string})=>console.error('Run:',run?.url??JSON.stringify(run)),(wait:unknown)=>console.error('Waiting:',JSON.stringify(wait)));
  console.log(JSON.stringify(result,null,1));
  // The Runner reports a passed run as unavailable while its temporary branch remains. A sandbox that
  // cannot delete refs always leaves it, so judge the run itself; the public cleanup workflow removes it.
  const passed=result.status==='passed'||result.status==='unavailable'&&result.conclusion==='success'&&result.run?.github?.conclusion==='success';
  if(passed&&result.status!=='passed')console.error('CI passed. '+(result.reason??''));
  process.exitCode=passed?0:1;
}finally{
  git('worktree','remove','--force',worktree);
}
