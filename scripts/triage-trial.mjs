// Read-only trial of the Orchestrator's triage on a real stopped ticket: rebuilds the ticket's state at its first
// hold (brief, ledger after the repeated rejections, last verdicts, ARCHITECTURE.md and ADRs at the ticket's base commit),
// asks the project's configured Orchestrator model for its decision and, for a ruling, the Verifier model for the review,
// and prints both structured answers with the runtime's verdict on them. It only calls the models: it starts no workflow,
// writes nothing under the Factory state or the repository, and runs each model read-only and ephemeral.
//
//   node scripts/triage-trial.mjs --intake <id> --outcome <key> --artifacts <outcome artifact directory> [--rounds 3] [--state <dir>]
//     [--triage cli:model:effort] [--review cli:model:effort]   (default: the project's triage and rulingReview roles)
//     [--replay <earlier output>]   re-judges an earlier run's answers with the current runtime; asks only for a missing review
// Both turns run in a scratch copy of the repository at the ticket's base commit (git archive), so neither can read a later fix.
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {modelFamily,triageBindings} from '../src/backend-config.ts';
import {judgeRulingReview,parseTriageDecision,reviewedRuling,rulingReviewPrompt,settleTriage,triagePrompt} from '../src/orchestrator-triage.ts';
import {ledgerText} from '../src/findings-ledger.ts';
import {roleResult} from '../src/role-result.ts';
import {projectGitEnvironment} from '../src/project-git-environment.ts';
import {FactoryStore} from '../src/store.ts';

const {values}=parseArgs({options:{intake:{type:'string'},outcome:{type:'string'},artifacts:{type:'string'},rounds:{type:'string',default:'3'},
  triage:{type:'string'},review:{type:'string'},replay:{type:'string'},
  state:{type:'string',default:join(process.env.LOCALAPPDATA??'','crucible')}}});
const rounds=Number(values.rounds);
const store=new FactoryStore(join(values.state,'factory.sqlite'),{readOnly:true});
const intake=store.intake(values.intake),project=intake.temporalProject??store.project(intake.project);
const planned=intake.plan?.find(item=>item.key===values.outcome);
const brief={outcome:planned?.outcome??intake.brief.outcome,acceptance:planned?.acceptance??intake.brief.acceptance};
const roles=store.selection().backend?.configuration?.roles,commands=store.selection().backend?.commands??{};
const url=store.tickets(intake.id).find(item=>item.outcome===values.outcome)?.ticket?.url;
store.close();

// The ledger at the first hold: the ticket's stored ledger up to its first ruling, or, for tickets older than the ledger,
// the first verdicts' findings rebuilt as the ledger would have recorded them (classes as the forensic record names them).
const ledgerFile=join(values.state,'ledgers',createHash('sha256').update(url??`${intake.id}/${values.outcome}`).digest('hex').slice(0,32)+'.json');
let entries=[],verdicts=[];
if(existsSync(ledgerFile)){
  const stored=JSON.parse(readFileSync(ledgerFile,'utf8')).entries;
  const firstRuling=stored.findIndex(entry=>entry.status==='settled-by-owner');
  entries=stored.slice(0,firstRuling<0?stored.length:firstRuling);
  const last=Math.max(...entries.map(entry=>entry.round));
  verdicts=entries.filter(entry=>entry.round===last).map(entry=>entry.summary);
}else{
  const reviews=readdirSync(values.artifacts).filter(name=>/^verifier/.test(name)).sort((a,b)=>a.length-b.length).slice(0,rounds);
  for(const [round,name] of reviews.entries()){
    let result;try{result=roleResult(join(values.artifacts,name));}catch{continue;}
    for(const finding of result.findings??[])entries.push({id:`F${entries.length+1}`,class:'boundary',summary:String(finding).replace(/\s+/g,' ').slice(0,300),
      status:'open',run:'trial',round:round+1,briefRevision:1});
    verdicts=(result.findings??[]).map(String);
  }
}
const counts=new Map();for(const entry of entries)if(!entry.class.startsWith('unclassified'))counts.set(entry.class,(counts.get(entry.class)??0)+1);
const recurringClass=[...counts].sort((a,b)=>b[1]-a[1])[0]?.[0];

// ARCHITECTURE.md and the ADRs at the ticket's base commit, read with git show.
const base=readFileSync(join(values.artifacts,'base.txt'),'utf8').trim();
const git=(...args)=>{try{return execFileSync('git',['-C',project.repo,...args],{env:projectGitEnvironment(),encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});}catch{return '';}};
const adrs=git('ls-tree','--name-only',base,'docs/adr/').split(/\r?\n/).filter(name=>/\.md$/i.test(name));
const architecture=[`ARCHITECTURE.md:\n${git('show',`${base}:ARCHITECTURE.md`).slice(0,4000)}`,...adrs.map(path=>`${path}:\n${git('show',`${base}:${path}`).slice(0,1500)}`)].join('\n\n').slice(0,8000);

const context={stop:'replan',reason:`Needs re-planning: the Verifier has rejected ${rounds} rounds for one class of finding (${recurringClass}).`,brief,
  ledger:ledgerText({version:1,entries}),verdicts,recurringClass,architecture,autonomy:project.autonomy??'conservative',rulings:0};

/** One read-only, ephemeral turn of a configured Codex role; returns its last message. */
const configured=triageBindings({version:1,roles});
const parse=(value,fallback)=>{if(!value)return fallback;const [cli,model,reasoning]=value.split(':');return {cli,model,reasoning};};
const bindings={triage:parse(values.triage,configured.triage),rulingReview:parse(values.review,configured.rulingReview)};
// The repository as it was at the ticket's base commit, extracted read-only from Git.
const workspace=mkdtempSync(join(tmpdir(),'triage-trial-repo-'));
execFileSync('tar',['-xf','-'],{cwd:workspace,input:execFileSync('git',['-C',project.repo,'archive',base],{env:projectGitEnvironment(),maxBuffer:512*1024*1024,windowsHide:true}),windowsHide:true});
const claude=()=>{try{return execFileSync('where',['claude'],{encoding:'utf8',windowsHide:true}).split(/\r?\n/).find(line=>/\.(exe|cmd)$/i.test(line.trim()))?.trim();}catch{}};
/** One read-only turn: Codex in its read-only sandbox, ephemeral; Claude in print mode with read tools only. Returns its last message. */
function turn(role,prompt){
  const binding=bindings[role],label=`${binding.cli} ${binding.model} ${binding.reasoning}`;
  if(binding.cli==='codex'){
    const output=join(mkdtempSync(join(tmpdir(),'triage-trial-')),'last.txt');
    const ran=spawnSync(commands.codex?.executable??'codex',['exec','-m',binding.model,'-c',`model_reasoning_effort="${binding.reasoning}"`,'--sandbox','read-only',
      '--ephemeral','--skip-git-repo-check','-C',workspace,'-o',output,'-'],{input:prompt,encoding:'utf8',windowsHide:true,maxBuffer:64*1024*1024,timeout:30*60_000});
    if(!existsSync(output))throw Error(`${role} turn produced no answer (exit ${ran.status}): ${(ran.stderr??'').slice(-1000)}`);
    return {model:label,text:readFileSync(output,'utf8')};
  }
  if(binding.cli==='claude'){
    const executable=commands.claude?.executable??claude();
    if(!executable)throw Error('No Claude Code CLI found');
    const ran=spawnSync(executable,['-p','--model',binding.model,'--effort',binding.reasoning,'--tools','Read,Grep,Glob','--permission-mode','default',
      '--output-format','json','--no-session-persistence'],{cwd:workspace,input:prompt,encoding:'utf8',windowsHide:true,maxBuffer:64*1024*1024,timeout:30*60_000,shell:/\.cmd$/i.test(executable)});
    let result;try{result=JSON.parse(ran.stdout).result;}catch{/* Below. */}
    if(typeof result!=='string')throw Error(`${role} turn produced no answer (exit ${ran.status}): ${(ran.stderr??ran.stdout??'').slice(-1000)}`);
    return {model:label,text:result};
  }
  throw Error(`The trial runs Codex and Claude turns; ${role} is ${JSON.stringify(binding)}`);
}
const json=text=>{const objects=[...text.matchAll(/\{[\s\S]*\}/g)].map(match=>match[0]);for(const candidate of objects.reverse())try{return JSON.parse(candidate);}catch{/* Next. */}};

const earlier=values.replay?JSON.parse(readFileSync(values.replay,'utf8')):undefined;
const orchestrator=earlier?earlier.orchestrator:turn('triage',triagePrompt(context));
const raw=earlier?earlier.orchestrator.answer:json(orchestrator.text);
const settled=settleTriage(parseTriageDecision(raw),context);
let review;
if(settled.kind==='rule'){
  const independent=modelFamily(bindings.triage)!==modelFamily(bindings.rulingReview);
  const kept=earlier?.review?.answer;
  const reviewer=kept?{model:earlier.review.model}:turn('rulingReview',rulingReviewPrompt(context,settled));
  const answer=kept??json(reviewer.text),judged=judgeRulingReview(answer,context,{independent});
  review={model:reviewer.model,answer,judged,applied:reviewedRuling(settled,judged,context).kind};
}
console.log(JSON.stringify({ticket:url??values.outcome,base,recurringClass,ledgerEntries:entries.length,
  orchestrator:{model:orchestrator.model,answer:raw},runtime:{decision:settled.kind,...(settled.kind==='ask-owner'?{why:settled.why}:{})},review},null,1));
