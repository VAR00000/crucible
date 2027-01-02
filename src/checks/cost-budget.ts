import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createDatabaseFolder,machineLeaseDirectory} from '../platform/machine-lease-access.ts';
import {parseConfigurationJson} from '../platform/configuration-file-error.ts';
import {stateIdentity} from '../platform/state-home.ts';
import {workingVersion} from '../platform/release.ts';
import {repositoryKey} from '../platform/repository-folder.ts';
import type {TokenSample,UsageProvider} from '../agents/provider-usage.ts';

type CostRole='orchestrator'|'developer'|'verifier'|'triage'|'rulingReview';
interface Limit {tokens?:number;usd?:number}
interface Price {input:number;output:number;cached:number;cacheCreation?:number}
interface BudgetSettings {
 goal?:Limit;
 projectDay?:Limit;
 machineDay?:Limit;
 roleShares?:Partial<Record<CostRole,number>>;
 prices?:Partial<Record<UsageProvider,Record<string,Price>>>;
}
export type CostPolicy=BudgetSettings;
export interface CostScope {
 state:string;
 project:string;
 repository:string;
 goal:string;
 ticket?:string;
 role:CostRole;
 repair?:number;
 /** A retry or a correction of an earlier invocation. */
 recovery?:true;
 /** The number of a parallel first-pass Verifier: 2 or 3. The primary one has none. */
 pass?:number;
 /** The final review of the whole goal, also when a ticket's workflow runs it. */
 goalReview?:true;
}
interface UsageRow extends CostScope {
 day:string;
 provider:UsageProvider|'unknown';
 usage:TokenSample[]|'unknown';
 model:string;
 effort:string;
 /** 'admitted' until the invocation ends, then 'finished'. Rows written before #795 have neither and count as finished. */
 run?:'admitted'|'finished';
 startedAt?:string;
 /** The end of the last stretch of work. An admitted row has one while its worker waits for its provider. */
 finishedAt?:string;
 /**
  * The Crucible version that started the run, or 'mixed' when another one continued it. Kept here and not in the scope: the scope is part
  * of the retained usage binding, which must stay the same when a run is taken up after an update.
  */
 version?:string;
 /** How long the agent's own commands ran. Absent where nobody timed them, null where a part of it is unknown. */
 commandMs?:number|null;
 /** Set when a run went on after it had ended: its earlier stretches in milliseconds, and the start of the current one. */
 workedMs?:number;
 resumedAt?:string;
 /** Its worker stopped before it recorded its own finish. */
 interrupted?:true;
 /** The invocation's first row id; rows split at UTC midnight share it, so stopping the invocation ends all of them. */
 invocation?:string;
}
/** Opens an ended row again, maybe on another version. The time between its end and `at` was a wait, so it never counts as work. */
function reopened({finishedAt,interrupted,...row}:UsageRow,at:string):UsageRow{
 if(!finishedAt||!row.startedAt)return row;
 const stretch=Date.parse(finishedAt)-Date.parse(row.resumedAt??row.startedAt);
 return {...continued(row),workedMs:(row.workedMs??0)+Math.max(0,stretch),resumedAt:at,commandMs:row.commandMs??null};
}
/** A row without a version comes from a Crucible that did not record it yet, so another one goes on with it. */
function continued(row:UsageRow,version=workingVersion(row.state)):UsageRow{
 return row.version===version?row:{...row,version:'mixed'};
}
interface UsageStart {scope:CostScope;provider:UsageProvider;at:string}
type ScopeKind='machine'|'project'|'goal'|'role';
export interface BudgetState {
 scope:ScopeKind;
 role?:CostRole;
 limits:Limit;
 spend:SpendTotal;
 remaining:Limit;
 state:'open'|'warning'|'held';
}
export interface SpendTotal {
 tokens:number;
 input:number;
 output:number;
 cached:number;
 cacheCreation:number;
 /** Invocations whose usage is incomplete; finished runs without any reported usage are among them. */
 unknown:number;
 /** Finished invocations whose provider reported no usage at all ("usage unknown"). */
 unreported:number;
 /** Admitted invocations that have not ended yet; their usage is not unknown, only not reported yet. */
 inFlight:number;
 usd:number;
 unknownCost:number;
 /** Invocations with reported usage for a model without a price. A dollar limit cannot count them. */
 unpriced:number;
 unpricedModels:string[];
 usageStatus:'complete'|'unknown'|'partly unknown';
 costStatus:'complete'|'unknown'|'partly unknown';
}
/** A threshold notice marks 80% of a limit; an unpriced notice marks usage that a dollar limit cannot count. */
interface Notice {key:string;day:string;state:string;scope:ScopeKind;project:string;repository:string;goal:string;role?:CostRole;
 kind?:'unpriced';models?:string[]}
export interface CostWake {workflowId:string;runId:string;invocationId:string}
interface Hold {id:string;scope:CostScope;day:string;
 /** When this wait began; a turn held again after a re-check starts a new one. */
 since?:string;reason:string;recheck:number;wake?:CostWake;budgets:ScopeKind[]}
type Admission={admitted:boolean;reason?:string};
const hash=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const utcDay=(at:string)=>at.slice(0,10);
const now=()=>new Date().toISOString();
const positive=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>0;
const rate=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const roles=['orchestrator','developer','verifier','triage','rulingReview'];
const providers=['codex','copilot','claude'];
// OpenAI Standard short-context rates in USD per million tokens for the current Codex models OpenAI lists;
// older models need a costBudgets.prices entry.
// https://developers.openai.com/api/docs/pricing
const openAIRate=(input:number,output:number,cached:number,cacheCreation=input*1.25)=>({input,output,cached,cacheCreation});
const sol=openAIRate(2,10,0.1);
const astra=openAIRate(8,40,0.4);
const openAIPrices:Record<string,Price>={
 'gpt-6.3-astra':astra,
 'gpt-6.2-astra':astra,
 'gpt-6.2-sol':sol,
 'gpt-6.1-sol':sol,
 'gpt-6.1-terra':openAIRate(1,5,0.05),
};

// GitHub Copilot bills usage in GitHub AI Credits (1 credit = USD 0.01) at its own per-model token rates, in USD per
// million tokens below (short-context tier; Claude Haiku 5.5 at its long-prompt rate, as for Claude Code). Models
// without a cache-write rate are billed at the input rate. Keys are Copilot model IDs with dots and spaces as dashes.
// https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing
const credits=(input:number,output:number,cached:number,cacheCreation=input)=>({input,output,cached,cacheCreation});
const copilotPrices:Record<string,Price>={
 'gpt-6-2-astra':credits(8,40,0.4,10),
 'gpt-6-astra':credits(10,50,1,12.5),
 'gpt-6-2-sol':credits(2,10,0.1,2.5),
 'gpt-6-1-sol':credits(2,10,0.1,2.5),
 'gpt-6-sol':credits(2,10,0.2,2.5),
 'gpt-6-1-terra':credits(1,5,0.05,1.25),
 'gpt-5-6-sol':credits(4,20,0.4,5),
 'gpt-5-6-luna':credits(0.2,1.2,0.02,0.25),
 'gpt-5-3-codex':credits(1.75,14,0.175),
 'gpt-5-4-nano':credits(0.2,1.25,0.02),
 'claude-fable-5-2':credits(8,40,0.2,10),
 'claude-fable-5-1':credits(10,50,0.25,12.5),
 'claude-fable-5':credits(10,50,1,12.5),
 'claude-opus-5-6':credits(4,20,0.2,5),
 'claude-opus-5-5':credits(4,20,0.2,5),
 'claude-opus-4-8':credits(5,25,0.5,6.25),
 'claude-sonnet-5-6':credits(2,10,0.1,2.5),
 'claude-sonnet-5-5':credits(2,10,0.1,2.5),
 'claude-sonnet-5':credits(2,10,0.2,2.5),
 'claude-sonnet-4-6':credits(3,15,0.3,3.75),
 'claude-sonnet-4':credits(3,15,0.3,3.75),
 'claude-haiku-5-5':credits(0.5,2.5,0.05,0.625),
 'claude-haiku-4-5':credits(1,5,0.1,1.25),
 'gemini-4-argon':credits(4,20,0.2),
 'gemini-4-carbon':credits(4,20,0.2),
 'gemini-4-hydrogen':credits(1.5,7.5,0.075),
 'gemini-4-neon':credits(3,15,0.15),
 'mai-code-2':credits(1,5,0.05),
 'mai-code-2-flash':credits(0.1,0.5,0.01),
 'mai-code-1-1-flash':credits(0.2,1.2,0.02),
 'grok-4-5':credits(2,6,0.5),
 'grok-4-6':credits(2,6,0.5),
 'grok-4-7':credits(2,6,0.5),
 'kimi-k3':credits(3,15,0.3),
};
const copilotPrice=(model:string)=>{
 const id=model.trim().toLowerCase().replace(/\s*\[1m\]$|-preview$/,'').replace(/[.\s]+/g,'-');
 if(Object.hasOwn(copilotPrices,id))return copilotPrices[id];
};

// Anthropic API list rates in USD per million tokens; cache writes use the 5-minute rate (1.25x input).
// Claude Haiku 5.5 uses its long-prompt rate, so an estimate never falls below the short-prompt bill.
// Claude Code reports token usage but often no price (for example under a subscription), so spend is always estimated from tokens.
// https://platform.claude.com/docs/en/about-claude/pricing
const claudeRate=(input:number,output:number,cached:number)=>({input,output,cached,cacheCreation:input*1.25});
const claudePrices:Record<string,Price>={
 'claude-fable-5-2':claudeRate(8,40,0.2),
 'claude-mythos-5-2':claudeRate(8,40,0.2),
 'claude-fable-5-1':claudeRate(10,50,0.25),
 'claude-mythos-5-1':claudeRate(10,50,0.25),
 'claude-fable-5':claudeRate(10,50,1),
 'claude-mythos-5':claudeRate(10,50,1),
 'claude-opus-5-6':claudeRate(4,20,0.2),
 'claude-opus-5-5':claudeRate(4,20,0.2),
 'claude-opus-5':claudeRate(5,25,0.5),
 'claude-opus-4-8':claudeRate(5,25,0.5),
 'claude-opus-4-7':claudeRate(5,25,0.5),
 'claude-opus-4-6':claudeRate(5,25,0.5),
 'claude-sonnet-5-6':claudeRate(2,10,0.1),
 'claude-sonnet-5-5':claudeRate(2,10,0.1),
 'claude-sonnet-5':claudeRate(2,10,0.2),
 'claude-sonnet-4-6':claudeRate(3,15,0.3),
 'claude-haiku-5-5':claudeRate(0.5,2.5,0.05),
 'claude-haiku-4-5':claudeRate(1,5,0.1),
};
// Claude Code accepts family aliases, which select the current model of that family.
const claudeAliases:Record<string,string>={fable:'claude-fable-5-2',opus:'claude-opus-5-6',sonnet:'claude-sonnet-5-6',haiku:'claude-haiku-5-5'};

/** Reported Claude IDs can carry a snapshot date or a context-window suffix, such as claude-haiku-4-5-20251001 or claude-opus-5-5[1m]. */
function claudePrice(model:string){
 const name=model.trim().toLowerCase().replace(/\[1m\]$/,'').replace(/-\d{8}$/,'');
 const id=Object.hasOwn(claudeAliases,name)?claudeAliases[name]!:name;
 if(Object.hasOwn(claudePrices,id))return claudePrices[id];
}

function modelPrice(prices:CostPolicy['prices'],provider:UsageProvider|'unknown',model:string){
 const models=provider==='unknown'?undefined:prices?.[provider];
 if(models&&Object.hasOwn(models,model))return models[model];
 if(provider==='codex'&&Object.hasOwn(openAIPrices,model))return openAIPrices[model];
 if(provider==='copilot')return copilotPrice(model);
 if(provider==='claude')return claudePrice(model);
}

/** What a bundled dollar estimate for each provider is based on, for setup status. */
export const priceBasis:Record<UsageProvider,string>={
 codex:'OpenAI API rates',
 copilot:'GitHub Copilot AI Credit rates',
 claude:'Anthropic API rates',
};

/** Whether Crucible bundles a price for a model, without configured overrides. */
export const bundledPrice=(provider:UsageProvider,model:string)=>!!modelPrice(undefined,provider,model);

/** The sources of the dollar estimates for these roles: configured prices or each provider's bundled rates. */
export function priceSources(roles:readonly {backend:UsageProvider;model:string}[],prices:CostPolicy['prices']):string[]{
 return [...new Set(roles.flatMap(({backend,model})=>prices?.[backend]&&Object.hasOwn(prices[backend]!,model)?['configured prices']:
  bundledPrice(backend,model)?[priceBasis[backend]]:[]))];
}

/** Configured roles whose model has no bundled or configured price, so a dollar limit cannot count their spend. */
export function unpricedRoles<T extends {backend:UsageProvider;model:string}>(roles:readonly T[],prices:CostPolicy['prices']):T[]{
 return roles.filter(({backend,model})=>!modelPrice(prices,backend,model));
}

/**
 * Dollar limits to offer when every configured role has a price. They come without a token count: most of a goal's tokens are cheap
 * cache reads, so a count derived from the prices is several times too low and would hold a goal after its first role (#1094).
 */
export function recommendCostBudgets(roles:readonly {backend:UsageProvider;model:string}[],prices:CostPolicy['prices']){
 const rates=roles.map(({backend,model})=>modelPrice(prices,backend,model));
 if(!rates.length||rates.some(price=>!price)||!rates.some(price=>Object.values(price!).some(Boolean)))return;
 return {goal:{usd:3},projectDay:{usd:10}};
}

function object(value:unknown,field:string,keys?:readonly string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error(field+' must be an object');
 const fields=value as Record<string,unknown>;
 const invalid=keys&&Object.keys(fields).find(key=>!keys.includes(key));
 if(invalid)throw Error(field+'.'+invalid+' is not supported');
 return fields;
}

/** Amounts are tokens or USD. Prices are USD per million tokens, keyed by provider and reported model. */
export function parseCostBudgets(value:unknown,where:'project'|'global'):BudgetSettings{
 const settings=object(value,'costBudgets',where==='global'?['goal','projectDay','machineDay','roleShares','prices']:['goal','projectDay','roleShares']);
 for(const key of ['goal','projectDay','machineDay'] as const){
  if(settings[key]===undefined)continue;
  const path='costBudgets.'+key,limit=object(settings[key],path,['tokens','usd']);
  if(limit.tokens===undefined&&limit.usd===undefined)throw Error(path+' must specify tokens or usd');
  if(limit.tokens!==undefined&&(!Number.isSafeInteger(limit.tokens)||!positive(limit.tokens)))
   throw Error(path+'.tokens must be a positive integer');
  if(limit.usd!==undefined&&!positive(limit.usd))throw Error(path+'.usd must be a positive number');
 }
 if(settings.roleShares!==undefined){
  const shares=object(settings.roleShares,'costBudgets.roleShares',roles);
  for(const [role,share] of Object.entries(shares)){
   if(!positive(share)||(share as number)>1)throw Error('costBudgets.roleShares.'+role+' must be greater than 0 and at most 1');
  }
  if(Object.values(shares).reduce<number>((sum,share)=>sum+(share as number),0)>1+Number.EPSILON)
   throw Error('costBudgets.roleShares must add up to at most 1');
 }
 if(settings.prices!==undefined){
  const prices=object(settings.prices,'costBudgets.prices',providers);
  for(const [provider,models] of Object.entries(prices)){
   const path='costBudgets.prices.'+provider;
   for(const [model,entry] of Object.entries(object(models,path))){
    if(!model.trim())throw Error(path+' needs a model name');
    const location=path+'.'+model,price=object(entry,location,['input','output','cached','cacheCreation']);
    for(const key of ['input','output','cached','cacheCreation']){
     if(key==='cacheCreation'&&price[key]===undefined)continue;
     if(!rate(price[key]))throw Error(location+'.'+key+' must be a non-negative number');
    }
   }
  }
 }
 return settings as BudgetSettings;
}

export function readBudgetFile(file:string|undefined,where:'project'|'global'){
 if(!file)return {};
 let text;
 try{text=readFileSync(file,'utf8');}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {};throw error;}
 const value=parseConfigurationJson(file,text)?.costBudgets;
 return value===undefined?{}:parseCostBudgets(value,where);
}

export function readCostPolicy(projectFile?:string,globalFile?:string):CostPolicy{
 const global=readBudgetFile(globalFile,'global'),project=readBudgetFile(projectFile,'project');
 return mergeCostPolicy(global,project);
}

export function mergeCostPolicy(global:CostPolicy,project:CostPolicy):CostPolicy{
 const policy={...global,...project};
 if(Object.keys(policy.roleShares??{}).length&&!policy.goal)throw Error('costBudgets.roleShares requires a goal budget');
 return policy;
}

export function hasCostLimits(policy:CostPolicy):boolean{
 return !!(policy.goal||policy.projectDay||policy.machineDay);
}

export function costLedgerFile(state:string,env:NodeJS.ProcessEnv=process.env):string{
 return join(machineLeaseDirectory(env)??state,'agent-spend.sqlite');
}

export function normalizedCostState(state:string):string{
 const identity=stateIdentity(state);
 return process.platform==='win32'?identity.toLowerCase():identity;
}

/** Codex and Copilot count what they read from the cache, and wrote to it, inside their input. Claude Code reports three separate counters. */
export const inputIncludesCache=(provider:string)=>provider==='codex'||provider==='copilot';

/**
 * What a model read in one sample, in three parts that add up: from the provider's cache, written to it, and new. Nothing when the parts
 * are not known. Copilot may leave out its cache writes; they are then a part of the new input, and the share from the cache stays right.
 */
export function readParts(provider:string,{input,cached,cacheCreation}:TokenSample):{cached:number;writes:number;fresh:number}|undefined {
 if(input===undefined||cached===undefined)return undefined;
 if(!inputIncludesCache(provider))return cacheCreation===undefined?undefined:{cached,writes:cacheCreation,fresh:input};
 const writes=cacheCreation??0;
 return input>=cached+writes?{cached,writes,fresh:input-cached-writes}:undefined;
}

function spend(rows:UsageRow[],prices:CostPolicy['prices']):SpendTotal{
 const total:SpendTotal={tokens:0,input:0,output:0,cached:0,cacheCreation:0,unknown:0,unreported:0,inFlight:0,usd:0,unknownCost:0,unpriced:0,unpricedModels:[],usageStatus:'complete',costStatus:'complete'};
 let knownUsage=false,knownCost=false;
 for(const row of rows){
  const running=row.run==='admitted';
  total.inFlight+=Number(running);
  // A running invocation without usage yet is pending, not unknown; so is the output of a message it is still writing.
  let unknown=row.usage==='unknown'&&!running,unknownCost=unknown,unpriced=false;
  total.unreported+=Number(unknown);
  for(const {input,output,cached,cacheCreation,model} of row.usage==='unknown'?[]:row.usage){
   total.input+=input??0;total.output+=output??0;total.cached+=cached??0;total.cacheCreation+=cacheCreation??0;
   const inclusive=inputIncludesCache(row.provider);
   total.tokens+=(input??0)+(output??0)+(inclusive?0:(cached??0)+(cacheCreation??0));
   const missingCreation=(row.provider==='claude'||row.provider==='copilot')&&cacheCreation===undefined;
   knownUsage ||= [input,output,cached,cacheCreation].some(count=>count!==undefined);
   unknown ||= input===undefined||output===undefined&&!running||cached===undefined||missingCreation;
   const name=model??row.model;
   const price=name!=='unknown'?modelPrice(prices,row.provider,name):undefined;
   if(!price){
    // No use costs nothing at any price, such as a turn that could not connect.
    unknownCost ||= input!==0||output!==0||cached!==0||missingCreation||!!cacheCreation;
    if([input,output,cached,cacheCreation].some(Boolean)){
     unpriced=true;
     if(name!=='unknown'&&!total.unpricedModels.includes(name))total.unpricedModels.push(name);
    }
    continue;
   }
   const paidInput=inclusive?readParts(row.provider,{input,cached,cacheCreation})?.fresh:input;
   const creationCost=cacheCreation===undefined?(missingCreation?undefined:0):
    cacheCreation===0?0:price.cacheCreation===undefined?undefined:cacheCreation*price.cacheCreation;
   const charges=[paidInput===undefined?undefined:paidInput*price.input,output===undefined?undefined:output*price.output,
    cached===undefined?undefined:cached*price.cached,creationCost];
   knownCost ||= charges.some((charge,index)=>charge!==undefined&&(index!==3||cacheCreation!==undefined));
   unknownCost ||= charges.some((charge,index)=>charge===undefined&&!(index===1&&running));
   total.usd+=charges.reduce<number>((sum,charge)=>sum+(charge??0),0)/1_000_000;
  }
  total.unknown+=Number(unknown);
  total.unknownCost+=Number(unknownCost);
  total.unpriced+=Number(unpriced);
 }
 if(total.unknown)total.usageStatus=knownUsage?'partly unknown':'unknown';
 if(total.unknownCost)total.costStatus=knownCost?'partly unknown':'unknown';
 return total;
}

/** Up to a number that is easy to say: whole dollars, or two leading digits of a token count. */
/** What a request may need where nothing was built yet: a small one takes 0.5 to 1.5 million tokens. */
const unknownNeed={tokens:5_000_000,usd:10};

function roundUp(unit:'tokens'|'usd',value:number){
 const step=unit==='usd'?1:10**Math.max(0,Math.floor(Math.log10(value))-1);
 return Math.ceil(value/step-1e-9)*step;
}

function assess(scope:ScopeKind,limits:Limit,usage:SpendTotal,role?:CostRole):BudgetState{
 const remaining:Limit={};
 let fraction=0;
 for(const unit of ['tokens','usd'] as const){
  const limit=limits[unit];
  if(limit===undefined)continue;
  const share=usage[unit]/limit;
  remaining[unit]=share>=1-Number.EPSILON?0:limit-usage[unit];
  fraction=Math.max(fraction,share);
 }
 return {scope,role,limits,spend:usage,remaining,state:fraction>=1-Number.EPSILON?'held':fraction>=0.8-Number.EPSILON?'warning':'open'};
}

function budgetLabel(budget:Pick<BudgetState,'scope'|'role'>,scope:CostScope):string{
 switch(budget.scope){
  case 'machine':return 'Machine daily budget';
  case 'project':return 'Project '+scope.project+' daily budget';
  case 'goal':return 'Goal '+scope.goal+' budget';
  case 'role':return 'Goal '+scope.goal+' '+budget.role+' budget';
 }
}

const invocations=(count:number)=>count+' invocation'+(count===1?'':'s');

function holdReason(scope:CostScope,budgets:BudgetState[]):string{
 const lines=budgets.map(budget=>{
  const parts=[];
  for(const unit of ['tokens','usd'] as const){
   if(budget.limits[unit]===undefined)continue;
   const format=(value:number)=>unit==='usd'?'USD '+Number(value.toPrecision(8)):value+' tokens';
   // Runs without any usage are named once below; this note counts the partly reported ones.
   const unknown=(unit==='tokens'?budget.spend.unknown:budget.spend.unknownCost)-budget.spend.unreported;
   const notes=[...(unknown>0?[(unit==='tokens'?budget.spend.usageStatus:budget.spend.costStatus)+' '+
     (unit==='usd'?'cost':'usage')+' across '+invocations(unknown)]:[]),
    ...(budget.spend.unreported?[invocations(budget.spend.unreported)+' finished with usage unknown']:[]),
    ...(budget.spend.inFlight?[invocations(budget.spend.inFlight)+' still in flight']:[])];
   parts.push(format(budget.spend[unit])+(unit==='usd'?' estimated':' recorded')+', '+format(budget.remaining[unit]!)+' left'+
    (notes.length?' ('+notes.join('; ')+')':''));
  }
  return budgetLabel(budget,scope)+' reached its limit. '+parts.join('. ')+'.';
 });
 return lines.join(' ')+' Raise the budget and Re-check, or stop the goal.';
}

export class CostLedger {
 private readonly db:DatabaseSync;
 constructor(path:string,readOnly=false){
  // The machine's ledger shares its folder with the CI export lock, which refuses a folder that others can read.
  if(!readOnly)createDatabaseFolder(path);
  this.db=new DatabaseSync(path,{readOnly,timeout:5000});
  // In one step, so that another process never opens a ledger with a part of its tables (portal fault 427).
  if(!readOnly)this.transaction(()=>this.db.exec(`
   CREATE TABLE IF NOT EXISTS cost_usage(id TEXT PRIMARY KEY, day TEXT NOT NULL, state TEXT NOT NULL, goal TEXT NOT NULL, document TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS cost_usage_day ON cost_usage(day);
   CREATE INDEX IF NOT EXISTS cost_usage_goal ON cost_usage(state,goal);
   CREATE TABLE IF NOT EXISTS cost_notices(key TEXT PRIMARY KEY, day TEXT NOT NULL, document TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS cost_notices_day ON cost_notices(day);
   CREATE TABLE IF NOT EXISTS cost_holds(id TEXT PRIMARY KEY, state TEXT NOT NULL, goal TEXT NOT NULL, ticket TEXT, reason TEXT NOT NULL, scope TEXT NOT NULL, recheck INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS cost_holds_goal ON cost_holds(state,goal);
  `));
 }
 close(){this.db.close();}
 /** False until a writer has made the tables of a new file. */
 ready(){return !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cost_holds'").get();}
 private transaction<T>(work:()=>T):T{
  this.db.exec('BEGIN IMMEDIATE');
  try{const result=work();this.db.exec('COMMIT');return result;}
  catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 private rows(sql:string,...args:string[]):UsageRow[]{
  return this.db.prepare('SELECT document FROM cost_usage WHERE '+sql).all(...args).map(row=>JSON.parse(String(row.document)));
 }
 /**
  * Return a bounded projection. The shared ledger also holds other installations and local paths.
  * A row's agent time is (workedMs ?? 0) + (finishedAt ?? now while running) - (resumedAt ?? startedAt).
  */
 usagePage(state:string,prices:CostPolicy['prices'],after=0,limit=1000,{goal,since=''}:{goal?:string;since?:string}={}){
  // The plus signs keep SQLite on the row order: by an index it would sort the whole ledger again for every page.
  const batch=this.db.prepare('SELECT rowid,id,document FROM cost_usage WHERE '+(goal===undefined?'+':'')+'state=? AND rowid>? AND +day>=?'+(goal===undefined?'':' AND goal=?')+' ORDER BY rowid LIMIT ?')
    .all(state,after,since,...(goal===undefined?[]:[goal]),limit+1);
  const rows=batch.slice(0,limit).flatMap(record=>{
   const row=JSON.parse(String(record.document)) as UsageRow;
   if(row.state!==state||row.goal==='removed')return [];
   const {day,goal,project,ticket,role,provider,repair,pass,goalReview,startedAt,finishedAt,workedMs,resumedAt,interrupted,version,commandMs}=row;
   const invocation=hash('report',String(row.invocation??record.id));
   const activity=row.recovery?'Recovery':goalReview?'Final review':role==='developer'?(repair?'Repairs':'Implementation'):
     role==='verifier'?(pass?'Parallel review':'Verification'):role==='orchestrator'?'Planning':'Coordination';
   // Copilot reports every request and a stopped Claude worker every message, so a run has one row for each model and effort it used.
   const samples=row.usage==='unknown'||!row.usage.length?[undefined]:row.usage;
   return [...Map.groupBy(samples,sample=>JSON.stringify([sample?.model??row.model,sample?.effort??row.effort]))].map(([key,own])=>{
    const [model,effort]=JSON.parse(key) as [string,string];
    const used=own.filter(sample=>!!sample&&[sample.input,sample.output,sample.cached,sample.cacheCreation].some(n=>n!==undefined)) as TokenSample[];
    const total=spend([{...row,usage:used.length?used:'unknown'}],prices);
    const complete=used.length===own.length&&used.every(sample=>sample.input!==undefined&&sample.output!==undefined&&sample.cached!==undefined&&
      (provider==='codex'||sample.cacheCreation!==undefined));
    const add=(key:'input'|'output'|'cached'|'cacheCreation')=>used.some(sample=>sample[key]!==undefined)?used.reduce((sum,sample)=>sum+(sample[key]??0),0):undefined;
    // Added up sample by sample, so that one which kept its cache to itself does not make the share of the others smaller.
    const parts=own.map(sample=>sample&&readParts(provider,sample)),read=(key:'cached'|'writes'|'fresh')=>parts.reduce((sum,part)=>sum+(part?.[key]??0),0);
    const reads=parts.some(Boolean)?{cached:read('cached'),writes:read('writes'),fresh:read('fresh'),partial:!parts.every(Boolean)}:undefined;
    // The final review judges the whole goal, whichever ticket was the last to finish.
    return {day,goal,project,ticket:goalReview?undefined:ticket,role,provider,model,effort,invocation,activity,startedAt,finishedAt,workedMs,resumedAt,version,commandMs:commandMs??undefined,parallel:pass?true:undefined,
      round:repair??0,running:row.run==='admitted',interrupted,usageStatus:complete?'complete':used.length?'partly unknown':'unknown',
      costStatus:!used.length?'unknown':used.length<own.length&&total.costStatus==='complete'?'partly unknown':total.costStatus,unpriced:!!total.unpriced,
      tokens:used.length?total.tokens:null,usd:!used.length||total.costStatus==='unknown'?null:total.usd,
      input:add('input'),output:add('output'),cached:add('cached'),writes:add('cacheCreation'),reads};
   });
  });
  return {rows,next:batch.length>limit?Number(batch[limit-1]!.rowid):undefined};
 }
 /** Every installation on this machine today, removed projects included. Only the total: the rows belong to others. */
 machineSpend(prices:CostPolicy['prices'],at=now()){return spend(this.dailyRows(at),prices);}
 goalRows(state:string,goal:string){return this.rows('state=? AND goal=?',state,goal);}
 dailyRows(at:string){return this.rows('day=?',utcDay(at));}
 projectSpend(state:string,project:string,at:string,policy:CostPolicy){
  const firstDay=(days:number)=>utcDay(new Date(Date.parse(at)-(days-1)*86_400_000).toISOString());
  const projectScope="state=? AND json_extract(document,'$.project')=?";
  const window='day BETWEEN ? AND ? AND '+projectScope;
  const args=[firstDay(30),utcDay(at),state,project];
  const rows=this.rows(window,...args);
  const report=(entries:UsageRow[],visible=entries)=>({
   total:spend(entries,policy.prices),
   work:[...new Map(visible.map(({goal,ticket})=>[JSON.stringify([goal,ticket]),{goal,ticket}])).values()],
  });
  const machineDay=policy.machineDay?this.dailyRows(at):undefined;
  // The machine total spans installations. Only this installation's tickets can be opened here.
  const machineToday=machineDay&&{...report(machineDay,machineDay.filter(row=>row.state===state)),hasRecords:machineDay.length>0};
  // Goal ceilings apply to the entire goal, including usage before the selected window.
  const goalRows=policy.goal?this.rows(projectScope+' AND goal IN (SELECT goal FROM cost_usage WHERE '+window+')',state,project,...args):[];
  return {
   7:report(rows.filter(row=>row.day>=firstDay(7))),
   30:report(rows),
   today:report(rows.filter(row=>row.day===utcDay(at))),
   machineToday,
   goals:[...Map.groupBy(goalRows,row=>row.goal).values()].map(entries=>report(entries)),
  };
 }
 /** How the limits that apply to one run stand now. */
 budgets(scope:CostScope,policy:CostPolicy,at=now()):BudgetState[]{
  return evaluateBudgets(scope,policy,policy.goal?this.goalRows(scope.state,scope.goal):[],
   policy.machineDay||policy.projectDay?this.dailyRows(at):[],scope.role);
 }
 /**
  * Limits to offer for the project's budgets that stop this run: what is used of them now, and room for each request that waits, by what a
  * built request of this project usually took, or an ample guess when there is none yet. Every request that a daily limit holds gets the
  * same offer. A limit of one unit only, as `crucible setup budget` sets it. The machine's limit is not the project's to set.
  */
 suggestRaise(scope:CostScope,policy:CostPolicy,at=now()):{goal?:Limit;day?:Limit;took?:Limit;/** What each waiting request gets at least. */room?:Limit;waiting?:number}{
  const held=this.budgets(scope,policy,at).filter(budget=>budget.state==='held'&&budget.scope!=='machine');
  if(!held.length)return {};
  const project="state=? AND json_extract(document,'$.project')=?",built=(rows:UsageRow[])=>rows.some(row=>row.role==='developer');
  const waiting=this.holds(scope.state).filter(hold=>hold.scope.project===scope.project);
  const open=new Set([scope.goal,...waiting.map(hold=>hold.scope.goal)]);
  const similar=[...Map.groupBy(this.rows(project+' AND day>=?',scope.state,scope.project,
   utcDay(new Date(Date.parse(at)-30*86_400_000).toISOString())),row=>row.goal)]
   .filter(([goal,rows])=>!open.has(goal)&&goal!=='removed'&&built(rows)&&rows.every(row=>row.run!=='admitted')).map(([,rows])=>spend(rows,policy.prices));
  const result:ReturnType<CostLedger['suggestRaise']>={};
  for(const {scope:kind,limits,spend:used} of held){
   const unit=(['tokens','usd'] as const).find(unit=>limits[unit]!==undefined&&used[unit]>=limits[unit])!;
   const amounts=similar.map(total=>total[unit]).filter(value=>value>0).sort((a,b)=>a-b),took=amounts[Math.floor(amounts.length/2)];
   const room=took===undefined?unknownNeed[unit]:took*1.5,share=kind==='role'?limits[unit]!/policy.goal![unit]!:1;
   const wanted=kind==='project'?used[unit]+room*open.size:Math.max(used[unit]*2/share,used[unit]/share+room);
   const key=kind==='project'?'day':'goal',limit=roundUp(unit,Math.max(wanted,limits[unit]!*1.5/share));
   if((result[key]?.[unit]??0)<limit)result[key]={[unit]:limit};
   if(took!==undefined)result.took??={[unit]:took};
   result.room??={[unit]:room};
   if(kind==='project')result.waiting=open.size;
  }
  return result;
 }
 private warn(scope:CostScope,budgets:BudgetState[],at:string){
  const day=utcDay(at);
  for(const budget of budgets){
   const subject=budget.scope==='machine'?[]:budget.scope==='project'?[scope.repository]:[scope.state,scope.goal,budget.role];
   // An unpriced notice keeps its first appearance but names every model found that day.
   const notice=(key:string,extra:Partial<Notice>={})=>this.db.prepare('INSERT INTO cost_notices VALUES (?,?,?) ON CONFLICT(key) DO '+
    (extra.kind==='unpriced'?'UPDATE SET document=excluded.document':'NOTHING'))
    .run(key,day,JSON.stringify({key,day,state:scope.state,scope:budget.scope,role:budget.role,goal:scope.goal,
     project:scope.project,repository:scope.repository,...extra} satisfies Notice));
   // Unpriced usage must never read as unlimited spend: say so once, while the dollar limit keeps counting priced usage.
   if(budget.limits.usd!==undefined&&budget.spend.unpriced)
    notice(hash(day,'unpriced',budget.scope,...subject),{kind:'unpriced',models:budget.spend.unpricedModels});
   if(budget.state!=='open')notice(hash(day,budget.scope,...subject));
  }
 }
 admit(id:string,scope:CostScope,provider:UsageRow['provider'],policy:CostPolicy,at=now(),enforce=true,wake?:CostWake,holdId=id):Admission{
  return this.transaction(()=>{
   const day=utcDay(at),holds=enforce?this.holds(scope.state,scope.goal):[];
   const current=holds.find(hold=>hold.id===holdId);
   if(current&&!current.recheck)return {admitted:false,reason:current.reason};
   const pending=current?undefined:holds.find(hold=>!hold.recheck&&hold.budgets.some(budget=>
    budget==='goal'||(budget==='role'?hold.scope.role===scope.role:hold.day===day)));
   const budgets=this.budgets(scope,policy,at);
   this.warn(scope,budgets,at);
   const exhausted=budgets.filter(budget=>budget.state==='held');
   if(enforce&&(exhausted.length||pending)){
    const reason=exhausted.length?holdReason(scope,exhausted):pending!.reason;
    const blocked=exhausted.length?exhausted.map(budget=>budget.scope):pending!.budgets;
    this.db.prepare('INSERT OR REPLACE INTO cost_holds VALUES (?,?,?,?,?,?,0)')
     .run(holdId,scope.state,scope.goal,scope.ticket??null,reason,JSON.stringify({scope,day,since:now(),wake,budgets:blocked}));
    return {admitted:false,reason};
   }
   this.db.prepare('DELETE FROM cost_holds WHERE id=?').run(holdId);
   const version=workingVersion(scope.state);
   const row:UsageRow={...scope,day,provider,usage:'unknown',model:'unknown',effort:'unknown',run:'admitted',startedAt:at,invocation:holdId,version};
   const retained=this.db.prepare('SELECT document FROM cost_usage WHERE id=?').get(id);
   // A readmitted (resumed) invocation is running again.
   const document=retained?{...reopened(continued(JSON.parse(String(retained.document)),version),at),run:'admitted'}:row;
   this.db.prepare('INSERT INTO cost_usage VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document')
    .run(id,day,scope.state,scope.goal,JSON.stringify(document));
   return {admitted:true};
  });
 }
 private usageRow(id:string,start?:UsageStart):UsageRow{
  const retained=this.db.prepare('SELECT document FROM cost_usage WHERE id=?').get(id);
  if(retained)return JSON.parse(String(retained.document)) as UsageRow;
  if(!start)throw Error('Usage has no admitted invocation');
  return {...start.scope,day:utcDay(start.at),provider:start.provider,usage:'unknown',model:'unknown',effort:'unknown',run:'admitted',startedAt:start.at,invocation:id,version:workingVersion(start.scope.state)};
 }
 readmit(id:string,policy:CostPolicy,at=now(),start?:UsageStart):Admission&{id:string}{
  const {day,provider,usage,model,effort,finishedAt,workedMs,resumedAt,interrupted,version,commandMs,...scope}=this.usageRow(id,start);
  const today=utcDay(at),usageId=day===today?id:hash(id,today);
  return {...this.admit(usageId,scope,provider,policy,at,hasCostLimits(policy),undefined,id),id:usageId};
 }
 /** `finished` marks the turn ended: without samples it then counts as usage unknown instead of in flight. */
 record(id:string,scope:CostScope,provider:UsageProvider,policy:CostPolicy,at:string,samples:TokenSample[],model?:string,effort?:string,finished=false){
  this.transaction(()=>{
   const day=utcDay(at),row:UsageRow={...scope,day,provider,usage:samples.length?samples:'unknown',
    model:model??'unknown',effort:effort??'unknown',run:finished?'finished':'admitted'};
   this.db.prepare('INSERT INTO cost_usage VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document')
    .run(id,day,scope.state,scope.goal,JSON.stringify(row));
   this.warn(row,this.budgets(row,policy,at),at);
  });
 }
 observe(id:string,samples:TokenSample[],policy:CostPolicy,at=now(),model?:string,effort?:string,provider?:UsageProvider,start?:UsageStart,finished=false,commandMs?:number){
  return this.transaction(()=>{
   const previous=this.usageRow(id,start);
   if(provider&&provider!==previous.provider&&previous.usage!=='unknown')throw Error('Invocation usage changed provider');
   const going=reopened(previous,at),row:UsageRow={...going,...(finished?{finishedAt:at}:{}),...(commandMs===undefined||going.commandMs===null?{}:{commandMs}),provider:provider??previous.provider,usage:samples.length?samples:'unknown',
    // Usage arriving means the invocation runs (again, after a resume); legacy rows keep no run state.
    model:model??'unknown',effort:effort??'unknown',...(finished?{run:'finished' as const}:previous.run?{run:'admitted' as const}:{})};
   this.db.prepare('INSERT INTO cost_usage VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document')
    .run(id,row.day,row.state,row.goal,JSON.stringify(row));
   this.warn(row,this.budgets(row,policy,row.day),row.day);
   return row.day;
  });
 }
 /** Ends an admitted row whose invocation moved its usage to a new UTC day's row. */
 finish(id:string,at=now()){
  this.db.prepare("UPDATE cost_usage SET document=json_set(document,'$.run','finished','$.finishedAt',coalesce(json_extract(document,'$.finishedAt'),?)) WHERE id=? AND json_extract(document,'$.run')='admitted'").run(at,id);
 }
 /** The worker of an admitted row waits for its provider: that is not agent time. */
 pause(id:string,at=now()){
  this.db.prepare("UPDATE cost_usage SET document=json_set(document,'$.finishedAt',coalesce(json_extract(document,'$.finishedAt'),?)) WHERE id=? AND json_extract(document,'$.run')='admitted'").run(at,id);
 }
 resume(id:string,at=now()){
  this.transaction(()=>{
   const retained=this.db.prepare('SELECT document FROM cost_usage WHERE id=?').get(id);
   if(retained)this.db.prepare('UPDATE cost_usage SET document=? WHERE id=?').run(JSON.stringify(reopened(JSON.parse(String(retained.document)),at)),id);
  });
 }
 /** The command time of an earlier process of this run. */
 commandMs(id:string):number{
  const retained=this.db.prepare("SELECT json_extract(document,'$.commandMs') AS ms FROM cost_usage WHERE id=?").get(id);
  return Number(retained?.ms??0);
 }
 /** Ends every admitted row of an invocation that stopped without its worker finishing it (stop, hosted Developer, wait). A hosted Developer that `settled` was not interrupted.
  * A worker that was cut off cannot say how long its last command ran, so the command time is then unknown. */
 finishInvocation(invocation:string,settled=false,at=now()){
  this.db.prepare("UPDATE cost_usage SET document=json_set(document,'$.run','finished','$.finishedAt',coalesce(json_extract(document,'$.finishedAt'),?)"+(settled?'':",'$.interrupted',json('true'),'$.commandMs',CASE WHEN json_extract(document,'$.finishedAt') IS NULL THEN NULL ELSE json_extract(document,'$.commandMs') END")+") WHERE (id=? OR json_extract(document,'$.invocation')=?) "+
   "AND json_extract(document,'$.run')='admitted'").run(at,invocation,invocation);
 }
 recheckHolds(state:string,goal:string,ticket?:string):Hold[]{
  const query=ticket===undefined?'':' AND ticket=?';
  return this.db.prepare('UPDATE cost_holds SET recheck=1 WHERE state=? AND goal=?'+query+' RETURNING id,scope,reason,recheck')
   .all(state,goal,...(ticket===undefined?[]:[ticket])).map(readHold);
 }
 /**
  * Project removal: the goals' holds go, and their spend stays in the machine and day totals but no longer names the project or
  * a goal, so a project registered again under the same ID starts with no spend of its own.
  */
 forgetGoals(state:string,goals:string[]){
  const list=JSON.stringify(goals);
  this.transaction(()=>{
   this.db.prepare('DELETE FROM cost_holds WHERE state=? AND goal IN (SELECT value FROM json_each(?))').run(state,list);
   this.db.prepare("UPDATE cost_usage SET goal='removed',document=json_remove(json_set(document,'$.goal','removed','$.project','removed'),'$.ticket') WHERE state=? AND goal IN (SELECT value FROM json_each(?))").run(state,list);
   // Its own warnings would name a goal that nobody can find any more. Those of a project or the machine stay.
   this.db.prepare("DELETE FROM cost_notices WHERE json_extract(document,'$.state')=? AND json_extract(document,'$.scope') IN ('goal','role') AND json_extract(document,'$.goal') IN (SELECT value FROM json_each(?))").run(state,list);
  });
 }
 /** The repositories that these goals spent on. */
 repositories(state:string,goals:string[]):string[]{
  return this.db.prepare("SELECT DISTINCT json_extract(document,'$.repository') AS repository FROM cost_usage WHERE state=? AND goal IN (SELECT value FROM json_each(?))")
   .all(state,JSON.stringify(goals)).map(row=>String(row.repository));
 }
 /** A repository has a new path. Its limits count every installation's spend there, so all of it moves, with the holds and warnings about it. */
 moveRepository(from:string,to:string){
  if(from===to)return;
  this.transaction(()=>{
   this.db.prepare("UPDATE cost_usage SET document=json_set(document,'$.repository',?) WHERE json_extract(document,'$.repository')=?").run(to,from);
   this.db.prepare("UPDATE cost_holds SET scope=json_set(scope,'$.scope.repository',?) WHERE json_extract(scope,'$.scope.repository')=?").run(to,from);
   for(const row of this.db.prepare("SELECT document FROM cost_notices WHERE json_extract(document,'$.repository')=?").all(from)){
    const notice={...JSON.parse(String(row.document)),repository:to} as Notice,old=notice.key;
    // The key of a project's warning names the repository, so that it appears once a day.
    if(notice.scope==='project')notice.key=notice.kind==='unpriced'?hash(notice.day,'unpriced','project',to):hash(notice.day,'project',to);
    this.db.prepare('DELETE FROM cost_notices WHERE key=?').run(old);
    this.db.prepare('INSERT OR IGNORE INTO cost_notices VALUES (?,?,?)').run(notice.key,notice.day,JSON.stringify(notice));
   }
  });
 }
 clear(id:string){this.db.prepare('DELETE FROM cost_holds WHERE id=?').run(id);}
 holds(state:string,goal?:string):Hold[]{
  return this.db.prepare('SELECT id,scope,reason,recheck FROM cost_holds WHERE state=?'+(goal===undefined?'':' AND goal=?'))
   .all(state,...(goal===undefined?[]:[goal])).map(readHold);
 }
 notices(state:string,at=now(),projects:readonly string[]=[]):Notice[]{
  const repositories=new Set(projects.map(repositoryKey));
  return this.db.prepare('SELECT document FROM cost_notices WHERE day=? ORDER BY rowid').all(utcDay(at))
   .map(row=>JSON.parse(String(row.document)) as Notice)
   .filter(notice=>notice.state===state||notice.scope==='machine'||notice.scope==='project'&&repositories.has(repositoryKey(notice.repository)));
 }
}

/** The rows of one repository. An older version recorded a linked worktree under its own path. */
function onRepository(rows:UsageRow[],repository:string):UsageRow[]{
 const wanted=repositoryKey(repository),same=new Map<string,boolean>();
 return rows.filter(row=>{
  if(!same.has(row.repository))same.set(row.repository,row.repository===repository||repositoryKey(row.repository)===wanted);
  return same.get(row.repository);
 });
}

function readHold(row:Record<string,unknown>):Hold{
 return {id:String(row.id),reason:String(row.reason),recheck:Number(row.recheck),...JSON.parse(String(row.scope))};
}

export function readCostLedger<T>(state:string,read:(ledger:CostLedger)=>T):T|undefined{
 const path=costLedgerFile(state);
 if(!existsSync(path))return;
 const ledger=new CostLedger(path,true);
 try{return ledger.ready()?read(ledger):undefined;}finally{ledger.close();}
}

export function budgetStatus(ledger:CostLedger|undefined,state:string,items:{scope:CostScope;policy:CostPolicy;tickets?:{ticket:string;tracker?:string}[]}[],at=now(),global=items[0]?.policy??{}){
 const daily=ledger?.dailyRows(at)??[],holds=ledger?.holds(state)??[];
 const projects=new Map<string,{scope:CostScope;policy:CostPolicy}>();
 for(const item of items)if(!projects.has(item.scope.project))projects.set(item.scope.project,item);
 const goals=items.filter(item=>item.scope.goal).map(({scope,policy,tickets:knownTickets})=>{
  const rows=ledger?.goalRows(state,scope.goal)??[],tracked=new Map(knownTickets?.map(item=>[item.ticket,item.tracker]));
  // The final review names the last ticket, but judges the whole goal.
  const direct=rows.filter(row=>!row.goalReview);
  for(const row of direct)if(row.ticket&&!tracked.has(row.ticket))tracked.set(row.ticket,undefined);
  const tickets=[...tracked].map(([ticket,tracker])=>{
   const entries=direct.filter(row=>row.ticket===ticket);
   const repairs=repairRounds(entries,policy.prices);
   return {ticket,tracker,spend:spend(entries,policy.prices),repairs};
  });
  const budgets=evaluateBudgets(scope,policy,rows,daily);
  return {goal:scope.goal,project:scope.project,spend:spend(rows,policy.prices),tickets,budgets,
   holds:holds.filter(hold=>hold.scope.goal===scope.goal).map(({scope,reason,recheck})=>({ticket:scope.ticket,role:scope.role,reason,recheck:!!recheck}))};
 });
 const machine=spend(daily,global.prices);
 return {day:utcDay(at),goals,projects:[...projects.values()].map(({scope,policy})=>{
  const recorded=spend(onRepository(daily,scope.repository),policy.prices);
  return {project:scope.project,spend:recorded,budgets:policy.projectDay?[assess('project',policy.projectDay,recorded)]:[]};
 }),machine:{spend:machine,budget:global.machineDay?assess('machine',global.machineDay,machine):undefined}};
}

function evaluateBudgets(scope:CostScope,policy:CostPolicy,goal:UsageRow[],daily:UsageRow[],forRole?:CostRole){
 const results:BudgetState[]=[];
 if(policy.goal){
  results.push(assess('goal',policy.goal,spend(goal,policy.prices)));
  for(const [role,share] of Object.entries(policy.roleShares??{})){
   if(forRole&&forRole!==role)continue;
   const limits=Object.fromEntries(Object.entries(policy.goal).map(([unit,limit])=>[unit,limit*share]));
   results.push(assess('role',limits,spend(goal.filter(row=>row.role===role),policy.prices),role as CostRole));
  }
 }
 if(policy.projectDay)results.push(assess('project',policy.projectDay,spend(onRepository(daily,scope.repository),policy.prices)));
 if(policy.machineDay)results.push(assess('machine',policy.machineDay,spend(daily,policy.prices)));
 return results;
}

function repairRounds(entries:UsageRow[],prices:CostPolicy['prices']){
 return [...new Set(entries.flatMap(row=>row.repair===undefined?[]:[row.repair]))].sort((a,b)=>a-b)
  .map(round=>({round,spend:spend(entries.filter(row=>row.repair===round),prices)}));
}

/** One goal's recorded spend, each ticket's and each repair round's; undefined when nothing was recorded. The final review names the last ticket, but judges the whole goal. */
export function goalSpendBreakdown(ledger:CostLedger,state:string,goal:string,prices:CostPolicy['prices']){
 const rows=ledger.goalRows(state,goal);
 if(!rows.length)return;
 const tickets=[...Map.groupBy(rows.filter(row=>row.ticket!==undefined&&!row.goalReview),row=>row.ticket!)]
  .map(([ticket,entries])=>({ticket,spend:spend(entries,prices),repairs:repairRounds(entries,prices)}));
 return {spend:spend(rows,prices),tickets};
}

/** Spend so far against each kind of limit: the whole goal, the project's UTC day and the machine's UTC day. */
export function plannedSpend(ledger:CostLedger|undefined,state:string,goal:string,repository:string,prices:CostPolicy['prices'],at=now()){
 const daily=ledger?.dailyRows(at)??[];
 return {goal:spend(ledger?.goalRows(state,goal)??[],prices),projectDay:spend(onRepository(daily,repository),prices),
  machineDay:spend(daily,prices)};
}

/**
 * The spending warnings of today. A goal that ended spends nothing more, so its own warning goes unless it still holds work (#1085). A missing
 * price stays: the next goal runs under the same incomplete limit. A closed Orchestrator chat of an ended goal holds nothing that anybody waits for.
 */
export function costBanners(ledger:CostLedger,state:string,at=now(),projects:readonly string[]=[],ended:ReadonlySet<string>=new Set()):string[]{
 const holds=ledger.holds(state).filter(hold=>!(ended.has(hold.scope.goal)&&hold.id.startsWith('foreground:')));
 const notices=ledger.notices(state,at,projects).filter(notice=>!(notice.kind!=='unpriced'&&(notice.scope==='goal'||notice.scope==='role')&&ended.has(notice.goal)&&
  !holds.some(hold=>hold.scope.goal===notice.goal)));
 const represented=new Set<Hold>();
 const banners=notices.flatMap(notice=>{
  const label=budgetLabel(notice,{...notice,repository:'',role:notice.role??'orchestrator'});
  if(notice.kind==='unpriced')return 'Cost budget ['+notice.day+'/'+notice.key+'] '+label+' has no price for '+
   (notice.models?.length?notice.models.join(', '):'some reported usage')+', so its dollar limit counts only priced usage. '+
   'Add costBudgets.prices for the model or set a token limit.';
  const matching=holds.filter(hold=>hold.budgets.includes(notice.scope)&&(notice.scope==='machine'||
   (notice.scope==='project'?hold.scope.repository===notice.repository:hold.scope.goal===notice.goal&&
    (notice.scope!=='role'||hold.scope.role===notice.role))));
  // One hold can stand on two limits, and its reason names both: an earlier warning said it all.
  if(matching.length&&matching.every(hold=>represented.has(hold)&&hold.reason.includes(label+' reached its limit')))return [];
  const reasons=new Set<string>();
  for(const hold of matching){represented.add(hold);reasons.add('Goal '+hold.scope.goal+' is held. '+hold.reason);}
  return 'Cost budget ['+notice.day+'/'+notice.key+'] '+label+' reached 80% of its limit.'+
   (reasons.size?' '+[...reasons].join(' '):'');
 });
 // A hold can remain open after its warning day.
 for(const reason of new Set(holds.filter(hold=>!represented.has(hold)).map(hold=>'Goal '+hold.scope.goal+' is held. '+hold.reason)))banners.push('Cost budget hold. '+reason);
 return banners;
}
