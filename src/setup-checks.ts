import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonicalPath} from './path-identity.ts';
import {evaluateCoverage} from './coverage-check.ts';
import {checkBudget,type CheckCommand} from './project.ts';
import {projectGitEnvironment} from './project-git-environment.ts';
import {assertNotFactoryRepository} from './self-target.ts';
import {commandLaunch} from './windows-command.ts';

type CheckResult={name:string;exitCode:number|null;error?:string;failure?:string};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * Setup feedback for an owner-approved check policy. Delivery still requires Runner evidence.
 * Each check's result is cached under its own command and budget, so saving one more check runs only that check.
 * Without `verify`, nothing runs; a check without a recorded result is reported in `unverified`.
 */
export function setupCheckResults(state:string,repo:string,file:string,checks:CheckCommand[],timeout:number,verify:boolean):
  {results:CheckResult[];unverified:string[]}|undefined{
  if(!checks.length)return;
  const project=digest([canonicalPath(repo),canonicalPath(file)]);
  const keys=checks.map(check=>digest([check,checkBudget(check,timeout)]));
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
      const {executable,args,windowsVerbatimArguments}=commandLaunch(check.executable,check.args,repo,env!);
      const started=Date.now()-2000;
      const result=spawnSync(executable,args,{cwd:repo,env,stdio:'ignore',windowsHide:true,windowsVerbatimArguments,
        timeout:checkBudget(check,timeout)});
      const error=(result.error as NodeJS.ErrnoException|undefined)?.code??result.signal;
      // A coverage check must also write a readable report that meets its minimums.
      const coverage=check.coverage&&result.status===0?evaluateCoverage(repo,check.coverage,[],{since:started}).failure:undefined;
      const outcome:CheckResult={name:check.name,exitCode:result.status,...(error?{error}:{}),...(coverage?{failure:coverage}:{})};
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
      if(result)write.run(project,digest([check,checkBudget(check,timeout)]),JSON.stringify(result));
    }
  }finally{db.close();}
}
