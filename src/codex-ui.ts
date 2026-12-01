// Native-status observation only; this does not establish model execution or delivery.
import {win32} from 'node:path';
import {samePath} from './path-identity.ts';
import {setTimeout as delay} from 'node:timers/promises';
import type {ModelChoice} from './native-model.ts';

export interface CodexStatusExpectation {version:string;modelName:string;reasoning:string;session:string;cwd:string}
export interface CodexFooterExpectation {modelId:string;modelName:string;reasoning:string;session:string}

/** Required native status items precede optional user items, without persisted settings. */
export function codexStatusLine(configured:unknown):string[]{
 const extra=Array.isArray(configured)&&configured.every(item=>typeof item==='string')?configured:['context-remaining'];
 return [...new Set(['thread-id','model','reasoning',...extra])];
}

function footer(terminal:unknown):{parts:string[];shortcuts:boolean}{
 if(!terminal||typeof terminal!=='object'||!('text' in terminal)||typeof terminal.text!=='string')return {parts:[],shortcuts:false};
 const lines=terminal.text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
 // Codex may append a connector warning to this native shortcut row.
 const shortcuts=/^← for agents · \? for shortcuts(?: · \u26a0\uFE0F? [1-9]\d* warnings? · f2 to view)?$/.test(lines.at(-1)??'');
 if(shortcuts)lines.pop();
 return {parts:(lines.at(-1)??'').split(' · ').map(part=>part.trim()),shortcuts};
}

function observesSessionFooter(terminal:unknown,session:string):boolean{
 const {parts,shortcuts}=footer(terminal),first=parts[0]??'';
 return (parts.length>=2||shortcuts)&&(first===session||first.endsWith(' '+session)&&first.slice(0,-session.length).trim()==='tab to queue message');
}

/** Only the current bottom footer supplies UI evidence; transcript text cannot. */
export function observesCodexFooter(terminal:unknown,expected:CodexFooterExpectation):boolean{
 const {parts}=footer(terminal);
 return observesSessionFooter(terminal,expected.session)
  &&[expected.modelId,expected.modelName].includes(parts[1]??'')&&parts[2]?.toLowerCase()===expected.reasoning.toLowerCase();
}

/** Observe without composer input or a default deadline. Native thread readback
 * proves the tuple when a narrow pane can display only the exact session ID. */
export async function waitForCodexUiReadiness(expected:CodexFooterExpectation,
 io:{read:()=>Promise<{text?:string}>;isLive:()=>boolean;readBinding?:()=>Promise<ModelChoice>;observationFailed?:(error:unknown)=>void},timeoutMs=0){
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<0)throw Error('Invalid Codex UI readiness timeout');
 const deadline=timeoutMs?Date.now()+timeoutMs:Infinity;
 let previous:string|undefined,pause=100;
 while(Date.now()<deadline){
  if(!io.isLive())throw Error('Native Codex UI or backend exited during startup');
  let terminal:{text?:string};
  try{terminal=await io.read();}catch(error){
   if(!io.isLive())throw Error('Native Codex UI or backend exited during startup');
   io.observationFailed?.(error);await delay(pause);pause=Math.min(1000,pause*2);continue;
  }
  if(io.readBinding?observesSessionFooter(terminal,expected.session):observesCodexFooter(terminal,expected)){
   if(io.readBinding){
    const actual=await io.readBinding();
    if(actual.modelId!==expected.modelId||actual.reasoningEffort!==expected.reasoning)
     throw Error('Native Codex model/effort does not match the role binding during UI readiness');
   }
   if(!io.isLive())throw Error('Native Codex UI or backend exited during startup');
   return terminal;
  }
  pause=terminal.text===previous?Math.min(1000,pause*2):100;previous=terminal.text;
  await delay(pause);
 }
 throw Error('Native Codex TUI readiness was not observed');
}

export async function waitForCodexStatus(expected:CodexStatusExpectation,io:{read:()=>Promise<{text?:string}>;
 status:()=>Promise<void>;isLive:()=>boolean;acknowledgmentFailed?:(error:unknown)=>void},timeoutMs=15000){
 let requested=false;const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline){
  if(!io.isLive())throw Error('Native Codex TUI exited during startup');
  const terminal=await io.read(),text=terminal.text??'';
  if(/Hooks need review/i.test(text))throw Error('Native Codex TUI requires ordinary hook review');
  const lines=text.split(/\r?\n/).map(line=>line.trim()),header=lines.findLastIndex(line=>line===`>_ OpenAI Codex (v${expected.version})`);
  if(header>=0&&lines.slice(header+1,header+4).some(line=>/^Resuming session(?:…|\.\.\.)$/.test(line))){await delay(100);continue;}
  const draft=[...text.matchAll(/^›[ \t]*(.*)$/gm)].at(-1)?.[1]?.trim();
  if(draft&&'/status'.includes(draft)){await delay(100);continue;}
  if(!requested&&text.includes(`>_ OpenAI Codex (v${expected.version})`)&&/›/.test(text)){
   requested=true;
   try{await io.status();}catch(error){io.acknowledgmentFailed?.(error);}
   continue; // A pre-command screen cannot acknowledge this status request.
  }
  if(requested&&observesCodexStatus(terminal,expected)){
   if(!io.isLive())throw Error('Native Codex TUI exited during startup');
   return terminal;
  }
  await delay(100);
 }
 throw Error('Native Codex TUI readiness was not observed');
}

export function observesCodexStatus(terminal:unknown,expected:CodexStatusExpectation):boolean{
 if(!terminal||typeof terminal!=='object'||!('text' in terminal)||typeof terminal.text!=='string')return false;
 const lines=terminal.text.split(/\r?\n/).map(line=>line.trim().replace(/^[│|]\s*/u,'').replace(/\s*[│|]$/u,'').trim());
 const header=lines.findLastIndex(line=>line===`>_ OpenAI Codex (v${expected.version})`);
 if(header<0)return false;
 const fields=new Map<string,string>();
 for(const line of lines.slice(header+1)){
  const match=/^(Model|Directory|Session):\s*(.+)$/.exec(line);
  if(!match)continue;
  if(fields.has(match[1]!))return false;
  fields.set(match[1]!,match[2]!.trim());
 }
 const directory=fields.get('Directory');
 return fields.get('Model')===`${expected.modelName} (reasoning ${expected.reasoning})`
  &&fields.get('Session')===expected.session
  &&typeof directory==='string'
  &&samePath(directory,expected.cwd);
}
