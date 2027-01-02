// Gathers the facts of a project's Invariants section (#989) from its repository and the dashboard snapshot. Invariants are read at
// the target branch's tip; their history from that branch's commits to the invariant files. Commit-keyed reads never change, so
// they are kept; the whole view is kept for a few seconds like the dashboard's spend sums. Every Git read but the tip lookup
// runs in the background, one call per turn of the event loop, so a first read never holds up the dashboard's requests.
import {checkFingerprint} from '../checks/check-fingerprint.ts';
import {commandFailure} from '../checks/command-failure.ts';
import {win32} from 'node:path';
import {leanCli,type LeanSpec} from '../checks/lean.ts';
import {committedRules,scopeInvariants} from '../checks/architecture.ts';
import {pathTypesAt,repositoryGit} from '../checks/affected-checks.ts';
import type {DashboardView} from './dashboard-model.ts';
import {DELIVERY_ROWS,rulesView,type CheckKind,type RuleAreaFact,type RuleChangeFact,type RuleCheckFact,type RulesFacts,type RulesView} from './dashboard-rules.ts';
import type {Invariant} from '../checks/invariant-verdict.ts';
import type {Project} from '../project/project.ts';
import {installedGit} from '../platform/windows-long-paths.ts';

/** How many rule-file commits the Changes tab reads. */
const CHANGE_COMMITS=20;
const VIEW_TTL_MS=10_000;
const commitCache=new Map<string,unknown>();
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
const viewCache=new Map<string,{at:number;value:RulesView}>();
function cached<T>(key:string,read:()=>T):T{
  if(commitCache.has(key))return commitCache.get(key) as T;
  const value=read();
  if(commitCache.size>2000)commitCache.clear();
  commitCache.set(key,value);
  return value;
}

type Git=(args:string[],input?:string)=>string;
let gitCalls=0;
/** Git processes the Invariants reader started so far (tests bound it). */
export const rulesGitCalls=()=>gitCalls;
const counted=(git:Git):Git=>(args,input)=>{gitCalls++;return git(args,input);};
/** A commit's invariants, read once: a commit's files never change. */
const rulesAt=(repo:string,commit:string)=>cached(`rules:${repo}:${commit}`,()=>{gitCalls++;return committedRules(repo,commit);});
const quote=(part:string)=>/[\s"]/.test(part)?JSON.stringify(part):part;
const command=(executable:string,args:readonly string[])=>[executable,...args].map(quote).join(' ');

/** The package script an `npm run x`, `npm test`, `pnpm x` or `yarn x` command runs; never a guess for anything else. */
export function packageScript(executable:string,args:readonly string[]):string|undefined{
  const tool=win32.basename(executable).replace(/\.(?:cmd|exe|ps1)$/i,'').toLowerCase();
  if(!['npm','pnpm','yarn'].includes(tool))return;
  const [first,second]=args;
  if(first==='run'||first==='run-script')return second&&!second.startsWith('-')?second:undefined;
  if(first==='test'||first==='t')return 'test';
  return tool!=='npm'&&first&&!first.startsWith('-')&&!['install','add','exec','dlx','ci'].includes(first)?first:undefined;
}

/** Each configured check as the page names it, in run order: fast checks, full checks, environment checks, then hosted CI. */
export function ruleChecks(project:Pick<Project,'checks'|'ciChecks'>):RuleCheckFact[]{
  const local=project.checks.map(check=>{
    let kind:CheckKind=check.appEvidence?'app evidence':check.coverage?'coverage':check.mutation?'mutation':check.property?'property test':check.args[0]===leanCli?'Lean proof':check.kind==='affected'?'affected check':check.environment?'environment check':'check';
    let tool=command(check.executable,check.args);
    try{
      // The Runner launches affected and environment checks through a wrapper; show the commands they declare.
      if(check.args[0]===leanCli){
        const spec=JSON.parse(check.args[1]!) as LeanSpec;
        tool=[spec.proof,spec.theorems.join(', '),spec.conformance].join(' · ');
      }else if(check.kind==='affected'){
        const spec=JSON.parse(check.args[1]??'') as {components?:{paths:string[];executable:string;args:string[]}[]};
        tool=(spec.components??[]).map(item=>`${command(item.executable,item.args)} (${item.paths.join(', ')})`).join('; ');
      }else if(check.appEvidence){
        const {declared}=JSON.parse(check.args[1]??'') as {declared?:{executable:string;args:string[]}};
        if(declared)tool=command(declared.executable,declared.args)+(check.environment?' · environment '+check.environment:'');
      }else if(check.environment){
        const spec=JSON.parse(check.args[1]??'') as {command?:{executable?:string;args?:string[]}};
        if(spec.command?.executable)tool=command(spec.command.executable,spec.command.args??[])+' · environment '+check.environment;
      }
    }catch{kind=check.environment?'environment check':kind;}
    const scriptName=check.kind==='test'?packageScript(check.executable,check.args):undefined;
    return {name:check.name,kind,tier:check.tier??'fast',tool,command:checkFingerprint(check.executable,check.args),...(scriptName?{scriptName}:{}),
      ...(check.coverage?{coverage:{...(check.coverage.minLines!==undefined?{minLines:check.coverage.minLines}:{})}}:{}),
      ...(check.mutation?{mutation:{maxSurvivors:check.mutation.maxSurvivors}}:{})} satisfies RuleCheckFact;
  });
  const order=(check:RuleCheckFact)=>check.kind==='app evidence'?3:check.kind==='environment check'?2:check.tier==='full'?1:0;
  return [...local.map((check,index)=>({check,index})).sort((a,b)=>order(a.check)-order(b.check)||a.index-b.index).map(({check})=>check),
    ...(project.ciChecks??[]).map(check=>({name:check.name,kind:'hosted CI' as const,tier:'full' as const,
      tool:`${check.provider} · ${check.workflow}`}))];
}

/** The `scripts` of package.json at a commit, or undefined without one. */
function scriptsAt(git:Git,repo:string,commit:string):Record<string,string>|undefined{
  return cached(`scripts:${repo}:${commit}`,()=>{
    try{
      const scripts=(JSON.parse(git(['show',`${commit}:package.json`])) as {scripts?:unknown}).scripts;
      if(!scripts||typeof scripts!=='object')return undefined;
      return Object.fromEntries(Object.entries(scripts).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
    }catch{return undefined;}
  });
}

/** Invariants (by number) a scope mistake makes apply everywhere: an unreadable `scope:` line, or a path that names nothing at the tip. */
function scopeTypos(repo:string,commit:string,rules:Invariant[],warnings:string[]):number[]{
  const typos=new Set<number>();
  for(const warning of warnings){
    const named=/^\S+ ([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+) has invalid scope/.exec(warning)?.[1];
    if(named)for(const rule of rules)if(rule.id===named)typos.add(rule.index);
    const numbered=/invariant scope is not a list of repository paths: (.*?) Those invariants/.exec(warning)?.[1];
    if(numbered)for(const match of numbered.matchAll(/(?:^|; )(\d+) \(/g))typos.add(Number(match[1]));
  }
  try{
    const {applies}=scopeInvariants(rules,[],paths=>pathTypesAt(repo,commit,paths));
    for(const rule of applies)if(rule.scope)typos.add(rule.index);
  }catch{/* Unknown paths stay unflagged when Git cannot say. */}
  return [...typos];
}

function areaFacts(git:Git,commit:string,rules:Invariant[]):RuleAreaFact[]{
  return [...new Set(rules.flatMap(rule=>rule.source?[rule.source]:[]))].map(file=>{
    let intro:string[]=[];
    try{intro=git(['show',`${commit}:${file}`]).replace(/\r\n/g,'\n').split(/^##[ \t]/m)[0]!.split('\n');}catch{/* Named by its file. */}
    const title=intro.map(line=>/^#[ \t]+(.+)$/.exec(line)?.[1]?.trim()).find(Boolean);
    const purpose=intro.map(line=>line.trim()).find(line=>line&&!line.startsWith('#'));
    return {file,...(title?{title}:{}),...(purpose?{purpose}:{})};
  });
}

/** Each `check:` note of a file, up to the end of its line: on a line of its own, in a list or behind the invariant's last sentence. "Before the check: read" is none. */
export const checkNotes=(text:string):string[]=>text.split(/\r?\n/)
  .flatMap(line=>/(?:^\s*(?:[-*]\s+)?|[.!?)]\*{0,2}\s+)(check:\s*\S.*?)(?=\s+(?:review|scope):|\s*$)/.exec(line)?.[1]??[]);
/** The `check:` notes of the invariant files at a commit: the reader joins an invariant's lines, so only the files still tell them apart. */
function checkLines(git:Git,commit:string,rules:Invariant[]):Record<string,string[]>{
  return Object.fromEntries([...new Set(rules.map(rule=>rule.source??'ARCHITECTURE.md'))].map(file=>{
    try{return [file,checkNotes(git(['show',`${commit}:${file}`]))];}
    catch{return [file,[]];}
  }));
}

const ruleKey=(rule:Invariant)=>rule.id??String(rule.index);
/** What one commit did to the invariants: compared with its first parent's invariants; a root commit adds every invariant. */
async function changeAt(repo:string,git:Git,line:string):Promise<RuleChangeFact|undefined>{
  const [commit,at,subject]=line.split('\x1f');
  if(!commit||!at)return;
  const key=`change:${repo}:${commit}`;
  if(commitCache.has(key))return commitCache.get(key) as RuleChangeFact|undefined;
  // Read the commit and its parent on separate turns; the parent's invariants are usually the next change's.
  await turn();
  try{rulesAt(repo,commit);}catch{/* Read again below. */}
  await turn();
  return cached(key,()=>{
    const read=(revision:string)=>{
      try{const set=rulesAt(repo,revision);return set.moduleError?undefined:set.invariants;}catch{return undefined;}
    };
    const after=read(commit);
    if(!after)return undefined;
    let parent:string|undefined;
    try{parent=git(['rev-parse','--verify','--quiet',commit+'^1']).trim()||undefined;}catch{/* A root commit, or history cut short. */}
    const before=parent?read(parent)??[]:[];
    const old=new Map(before.map(rule=>[ruleKey(rule),rule]));
    const added:string[]=[],edited:string[]=[];
    for(const rule of after){
      const previous=old.get(ruleKey(rule));
      if(!previous)added.push(ruleKey(rule));
      else if(previous.rule!==rule.rule||JSON.stringify(previous.scope)!==JSON.stringify(rule.scope))edited.push(ruleKey(rule));
      old.delete(ruleKey(rule));
    }
    const removed=[...old.keys()];
    return added.length||edited.length||removed.length?{at,commit,subject:subject??'',added,edited,removed}:undefined;
  });
}

export interface RulesInput {
  project:Pick<Project,'id'|'repo'|'target'|'checks'|'ciChecks'>;
  view:Pick<DashboardView,'running'|'needsYou'|'history'>;
  contract?:RulesFacts['contract'];
  now?:number;
}
/** What the invariant files at one tip say: read once per tip commit. */
interface TipFacts {rules:Invariant[];warnings:string[];areas:RuleAreaFact[];scopeTypos:number[];changes:RuleChangeFact[];checkLines:Record<string,string[]>;scripts?:Record<string,string>}
const tipCache=new Map<string,TipFacts|{problem:string}>();
const preparing=new Map<string,Promise<void>>();
export const RULES_PENDING='Reading the invariants…';

const unreadable=(error:unknown)=>commandFailure('The invariants could not be read from the repository.',{error:(error as Error).message});
/** Reads what the invariant files at a tip say, yielding between Git calls; the result lands in the tip cache. */
function prepareTip(repo:string,git:Git,commit:string):Promise<void>{
  const key=`${repo}\0${commit}`;
  const running=preparing.get(key);
  if(running!==undefined)return running;
  const work=(async()=>{
    await turn();
    let set;
    try{set=rulesAt(repo,commit);}
    catch(error){tipCache.set(key,{problem:unreadable(error)});return;}
    const rules=set.invariants,warnings=set.warnings;
    await turn();
    let log:string[]=[];
    try{log=git(['log','-n',String(CHANGE_COMMITS),'--format=%H%x1f%cI%x1f%s',commit,'--','docs/invariants','ARCHITECTURE.md']).split('\n').filter(Boolean);}
    catch{/* No history: the Changes tab lists verdicts only. */}
    const changes:RuleChangeFact[]=[];
    for(const line of log){const change=await changeAt(repo,git,line);if(change)changes.push(change);}
    await turn();
    const areas=areaFacts(git,commit,rules);
    await turn();
    const lines=checkLines(git,commit,rules);
    await turn();
    const typos=scopeTypos(repo,commit,rules,warnings);
    await turn();
    const scripts=scriptsAt(git,repo,commit);
    if(tipCache.size>200)tipCache.clear();
    tipCache.set(key,{rules,warnings,areas,checkLines:lines,scopeTypos:typos,changes,...(scripts?{scripts}:{})});
  })().catch((error:unknown)=>{tipCache.set(key,{problem:unreadable(error)});}).finally(()=>preparing.delete(key));
  preparing.set(key,work);
  return work;
}
/** Reads package.json at delivered commits in the background, one per turn; until then a check shows the tip's script. */
function prepareScripts(repo:string,git:Git,commits:string[]){
  const missing=commits.filter(sha=>!commitCache.has(`scripts:${repo}:${sha}`));
  if(!missing.length||preparing.has(`scripts\0${repo}`))return;
  preparing.set(`scripts\0${repo}`,(async()=>{
    for(const sha of missing){await turn();scriptsAt(git,repo,sha);}
  })().catch(()=>{}).finally(()=>preparing.delete(`scripts\0${repo}`)));
}

/**
 * The Invariants section of one project, or a problem the page shows in its place. The first read at a new tip starts reading the
 * invariant files in the background and answers `pending`; the page asks again shortly.
 */
export function readProjectRules({project,view,contract,now=Date.now()}:RulesInput):RulesView|{problem:string;pending?:true}{
  const kept=viewCache.get(project.id);
  if(kept&&now-kept.at<VIEW_TTL_MS&&now>=kept.at)return kept.value;
  let git:Git,commit:string;
  try{
    git=counted(repositoryGit(project.repo,installedGit(project.repo)));
    commit=git(['rev-parse','--verify','--quiet',`${project.target}^{commit}`]).trim();
  }catch(error){
    // Git ends with 1 when it looked and found no such branch. Anything else is another fault, such as a folder it refuses to read.
    return {problem:(error as {status?:number}).status===1
      ?`The invariants could not be read: the target branch ${project.target} was not found in the repository.`
      :unreadable(error)};
  }
  const tip=tipCache.get(`${project.repo}\0${commit}`);
  if(!tip){void prepareTip(project.repo,git,commit);return {problem:RULES_PENDING,pending:true};}
  if('problem' in tip)return tip;
  // Scripts of the deliveries the Deliveries tab shows: the newest first.
  const shown=[...view.running??[],...view.needsYou??[],...view.history??[]].filter(goal=>goal.project===project.id)
    .flatMap(goal=>goal.outcomes.flatMap(outcome=>outcome.state==='delivered'&&outcome.deliveredAt&&outcome.commit?.sha&&/^[a-f\d]{7,64}$/i.test(outcome.commit.sha)
      ?[{sha:outcome.commit.sha,at:Date.parse(outcome.deliveredAt)}]:[]))
    .sort((a,b)=>b.at-a.at).map(item=>item.sha);
  const deliveredCommits=[...new Set(shown)].slice(0,DELIVERY_ROWS);
  prepareScripts(project.repo,git,deliveredCommits);
  const scripts=Object.fromEntries(deliveredCommits.flatMap(sha=>{
    const found=commitCache.get(`scripts:${project.repo}:${sha}`) as Record<string,string>|undefined;
    return found?[[sha,found]]:[];
  }));
  const checks=ruleChecks(project).map(check=>{
    const script=check.scriptName?tip.scripts?.[check.scriptName]:undefined;
    return script?{...check,script}:check;
  });
  const value=rulesView({project:project.id,now,rules:tip.rules,areas:tip.areas,checkLines:tip.checkLines,warnings:tip.warnings,scopeTypos:tip.scopeTypos,checks,
    ...(contract?{contract}:{}),changes:tip.changes,scriptsAt:scripts,view});
  viewCache.set(project.id,{at:now,value});
  return value;
}

/** Reads the invariants and waits for any background reading to finish: for tests and the command line. */
export async function readProjectRulesSettled(input:RulesInput):Promise<RulesView|{problem:string;pending?:true}>{
  for(let attempt=0;attempt<100;attempt++){
    const value=readProjectRules(input);
    if(!('pending' in value&&value.pending))return value;
    await Promise.all(preparing.values());
  }
  return readProjectRules(input);
}
