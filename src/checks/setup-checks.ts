import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonicalPath} from '../platform/path-identity.ts';
import {evaluateCoverage} from './coverage-check.ts';
import {mutationFailure,mutationReportLimit,noMutationFiles} from './mutation-check.ts';
import {checkBudget,type CheckCommand} from '../project/project.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {assertNotFactoryRepository} from '../platform/self-target.ts';
import {commandLaunch} from '../platform/windows-command.ts';

/** `note` says how a result was verified when that differs from a delivery: a mutation or affected check ran with no changed files. */
type CheckResult={name:string;exitCode:number|null;error?:string;failure?:string;note?:string};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const resultKey=(check:CheckCommand,timeout:number)=>digest(check.mutation||check.kind==='affected'?[check,checkBudget(check,timeout),'delivery-environment']:[check,checkBudget(check,timeout)]);

/**
 * Setup feedback for an owner-approved check policy. Delivery still requires Runner evidence.
 * Each check's result is cached under its own command and budget, so saving one more check runs only that check.
 * Without `verify`, nothing runs; a check without a recorded result is reported in `unverified`.
 */
export function setupCheckResults(state:string,repo:string,file:string,checks:CheckCommand[],timeout:number,verify:boolean):
  {results:CheckResult[];unverified:string[]}|undefined{
  if(!checks.length)return;
  const project=digest([canonicalPath(repo),canonicalPath(file)]);
  // A mutation or affected check verified before #74 ran without its delivery environment: its recorded failure is not reused.
  const keys=checks.map(check=>resultKey(check,timeout));
  const path=join(state,'setup-checks.sqlite');
  const unverified=()=>({results:[],unverified:checks.map(check=>check.name)});
  if(verify){
    assertNotFactoryRepository(repo,undefined,false,state);
    mkdirSync(state,{recursive:true});
  }else if(!existsSync(path))return unverified();
  const db=new DatabaseSync(path,{readOnly:!verify,timeout:1000});
  try{
    if(verify){
      db.exec('BEGIN IMMEDIATE');
      db.exec('CREATE TABLE IF NOT EXISTS check_result (project TEXT NOT NULL, check_key TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (project,check_key))');
    }else if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='check_result'").get())return unverified();
    const read=db.prepare('SELECT result FROM check_result WHERE project=? AND check_key=?');
    const saved=keys.map(key=>read.get(project,key));
    const env=verify?projectGitEnvironment():undefined;
    const write=verify?db.prepare('INSERT OR REPLACE INTO check_result (project,check_key,result) VALUES (?,?,?)'):undefined;
    const results:CheckResult[]=[],missing:string[]=[];
    checks.forEach((check,index)=>{
      const row=saved[index];
      if(row){results.push({...JSON.parse(String(row.result)) as CheckResult,name:check.name});return;}
      // An environment check reaches a real environment: setup never runs it; the Runner does at delivery (#615).
      if(!verify||check.environment){missing.push(check.name);return;}
      // The environment a delivery gives the check (invocation-worker.ts), with no candidate: nothing changed, so a mutation command
      // gets an empty list and an affected check compares the checked-out commit with itself.
      const head=check.kind==='affected'?spawnSync('git',['rev-parse','HEAD'],{cwd:repo,env,encoding:'utf8',windowsHide:true}).stdout.trim():'';
      const checkEnv={...env!,...(check.mutation?{HERDR_MUTATION_FILES:noMutationFiles}:{}),
        ...(/^[a-f\d]{40,64}$/.test(head)?{HERDR_CHECK_BASE:head,HERDR_CHECK_CANDIDATE:head}:{})};
      const {executable,args,windowsVerbatimArguments}=commandLaunch(check.executable,check.args,repo,checkEnv);
      const started=Date.now()-2000;
      const result=spawnSync(executable,args,{cwd:repo,env:checkEnv,stdio:['ignore',check.mutation?'pipe':'ignore','ignore'],windowsHide:true,windowsVerbatimArguments,
        timeout:checkBudget(check,timeout),...(check.mutation?{encoding:'utf8' as const,maxBuffer:mutationReportLimit}:{})});
      const error=(result.error as NodeJS.ErrnoException|undefined)?.code??result.signal;
      // A mutation report is validated as a delivery does: one JSON array of strings on stdout, within the survivor limit.
      const mutation=!check.mutation?undefined:error==='ENOBUFS'?'Mutation report exceeds 64 KiB.':
        result.status===0?mutationFailure(String(result.stdout??''),check.mutation.maxSurvivors):undefined;
      // A coverage check must also write a readable report that meets its minimums.
      const coverage=check.coverage&&result.status===0?evaluateCoverage(repo,check.coverage,[],{since:started}).failure:undefined;
      const failure=mutation??coverage;
      const noted=check.mutation||check.kind==='affected';
      const outcome:CheckResult={name:check.name,exitCode:mutation&&result.status===null?0:result.status,...(error&&!mutation?{error}:{}),...(failure?{failure}:{}),
        ...(noted?{note:`Verified with no changed files${check.mutation?', not as a full mutation run':''}.`}:{})};
      write!.run(project,keys[index]!,JSON.stringify(outcome));
      results.push(outcome);
    });
    if(verify)db.exec('COMMIT');
    return {results,unverified:missing};
  }catch(error){
    if(verify&&db.isTransaction)db.exec('ROLLBACK');
    throw error;
  }finally{db.close();}
}

/** Records observed results for checks, as a verification run would. Used for runs observed outside setup status. */
export function recordSetupCheckResults(state:string,repo:string,file:string,checks:CheckCommand[],timeout:number,
  results:{name:string;exitCode:number|null}[]){
  const project=digest([canonicalPath(repo),canonicalPath(file)]);
  mkdirSync(state,{recursive:true});
  const db=new DatabaseSync(join(state,'setup-checks.sqlite'),{timeout:1000});
  try{
    db.exec('CREATE TABLE IF NOT EXISTS check_result (project TEXT NOT NULL, check_key TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (project,check_key))');
    const write=db.prepare('INSERT OR REPLACE INTO check_result (project,check_key,result) VALUES (?,?,?)');
    for(const check of checks){
      const result=results.find(item=>item.name===check.name);
      if(result)write.run(project,resultKey(check,timeout),JSON.stringify(result));
    }
  }finally{db.close();}
}
