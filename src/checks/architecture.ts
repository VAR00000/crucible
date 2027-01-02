import {createHash} from 'node:crypto';
import {lstatSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import type {Project} from '../project/project.ts';
import {repositoryGit,pathMatches,pathTypesAt,readAffectedPaths,validRepositoryPath} from './affected-checks.ts';
import {indentOf,listIndent,listInvariants,listItem,suppliedAssignment,suppliedInvariants,titledInvariants,withAssignment,type Invariant,type ItemAbove} from './invariant-verdict.ts';
import {LESSONS_FILE,readLessons} from './lessons.ts';
import {canonicalPath} from '../platform/path-identity.ts';
import {installedGit} from '../platform/windows-long-paths.ts';
import {factoryHome} from '../platform/state-home.ts';
import type {ArchitectureRuleSnapshot,ArchitectureSettings} from '../contracts/invocation.ts';
export type {ArchitectureRuleSnapshot,ArchitectureSettings} from '../contracts/invocation.ts';

export function parseArchitectureSettings(value:unknown):ArchitectureSettings{
  const item=value as Record<string,unknown>;
  if(!item||typeof item!=='object'||Array.isArray(item)||!Object.keys(item).length||Object.keys(item).some(key=>key!=='rules'&&key!=='words')
    ||item.rules!==undefined&&(typeof item.rules!=='string'||!item.rules.trim())
    ||item.words!==undefined&&(!Number.isSafeInteger(item.words)||(item.words as number)<1))
    throw Error('architecture must be {"rules":"<path to a house-rules Markdown file>","words":500} with at least one of them');
  return {...(item.rules!==undefined?{rules:item.rules as string}:{}),...(item.words!==undefined?{words:item.words as number}:{})};
}

/** The owner's standing architecture preferences that exist: the project's file, then the user's. */
export function architectureRules(project:Pick<Project,'repo'|'architecture'>,env:NodeJS.ProcessEnv=process.env):string[]{
  const configured=project.architecture?.rules;
  const candidates=[configured?(isAbsolute(configured)?configured:resolve(project.repo,configured)):join(project.repo,'.factory','architecture.md'),
    ...(env.LOCALAPPDATA?[join(factoryHome(env.LOCALAPPDATA),'architecture.md')]:[])];
  return candidates.filter(path=>{try{return statSync(path).isFile();}catch{return false;}});
}

const ruleHash=(path:string)=>createHash('sha256').update(readFileSync(path)).digest('hex');

export function captureArchitectureRules(project:Pick<Project,'repo'|'architecture'>):ArchitectureRuleSnapshot{
  return architectureRules(project).map(file=>{
    const path=canonicalPath(file);
    return [path,ruleHash(path)];
  });
}

export class ArchitectureRulesChanged extends Error {}

export function assertArchitectureRules(project:Pick<Project,'repo'|'architecture'>,snapshot:ArchitectureRuleSnapshot):void{
  const current=architectureRules(project).map(file=>({file,path:canonicalPath(file)}));
  const changes:string[]=[];
  for(const [path,hash] of snapshot){
    const index=current.findIndex(rule=>rule.path===path);
    if(index<0){changes.push(`removed ${path}`);continue;}
    const {file}=current.splice(index,1)[0]!;
    try{if(ruleHash(path)!==hash)changes.push(`changed ${file}`);}
    catch(error){changes.push(`could not read ${file} (${(error as NodeJS.ErrnoException).code??(error as Error).message})`);}
  }
  for(const {file} of current)changes.push(`added ${file}`);
  if(changes.length)throw new ArchitectureRulesChanged(`Architecture house rules differ from the start snapshot. ${changes.join(', ')}. `+
    'Restore the approved files or ask the owner to review the changes and re-approve a new request.');
}

/** The line the Orchestrator receives so the architecture skill reads the house rules. */
export function architectureRulesLine(project:Pick<Project,'repo'|'architecture'>,env:NodeJS.ProcessEnv=process.env,
  rules:readonly string[]=architectureRules(project,env)):string{
  return rules.length?`Architecture house rules (project first, they outrank your defaults): ${rules.join('; ')}.`:'Architecture house rules: none.';
}

function readMarkdown(file:string):string|undefined{
  try{return statSync(file).isFile()?readFileSync(file,'utf8'):undefined;}catch{return undefined;}
}

function hasDecisionRecords(directory:string):boolean{
  try{return readdirSync(directory).some(name=>/\.md$/i.test(name)&&!!readMarkdown(join(directory,name))?.trim());}
  catch{return false;}
}

const SECTION=/^#{2,3}\s+(?:\d+\.\s*)?Invariants\s*\n([\s\S]*?)(?=^#{1,3}\s|(?![\s\S]))/m;

/**
 * Every numbered invariant of an ARCHITECTURE.md, ordered by number: the items of its Invariants section, then bold-titled
 * invariants later in the document that continue the numbering, as `N. **Title.** text` items or `**N. Title.** text`
 * paragraphs. Gaps and duplicates keep what exists (the first of a duplicate) and give a one-line warning.
 */
export function documentInvariants(document:string):{invariants:Invariant[];warning?:string;scopeWarning?:string}{
  // A `scope:` line is kept as one marked token through the joining of continuation lines, then read off its invariant.
  const text=document.replaceAll('\r\n','\n').replace(SCOPE_LINE,(_line,list:string)=>`${SCOPE_OPEN}${list.trim()}${SCOPE_CLOSE}`),match=SECTION.exec(text);
  const section=match?.[1]?.trimEnd();
  if(!match||!section)return {invariants:[]};
  // A `**N. Title.**` paragraph in the section reads as the item `N. **Title.**`.
  const found:Invariant[]=listInvariants(section.replace(/^\*\*(\d+)\.\s+([^*]+?)\*\*/gm,'$1. **$2**'),{numberedOnly:true});
  if(!found.length)return {invariants:[]};
  const rest=text.slice(match.index+match[0].length),listedMax=Math.max(0,...found.map(item=>item.index));
  let current:Invariant|undefined,above:ItemAbove|undefined,blank=false;
  const lines=rest.split(/^(?=#{1,6}\s)/m).flatMap(part=>{
    const own=part.split('\n'),list=listIndent(own,/^\s*\d+[.)]\s+\*\*[^*]+\*\*/);
    return own.map(line=>({line,list}));
  });
  for(const {line,list} of lines){
    const item=listItem(line,list,above),listed=item?.number!==undefined&&item.titled?item:undefined,paragraph=/^\*\*(\d+)\.\s+([^*]+?)\*\*(.*)$/.exec(line);
    const index=listed?.number??Number(paragraph?.[1]);
    // Only numbers past the section's own continue it; a later numbered list starting at 1 is something else.
    if((listed||paragraph)&&index>listedMax){
      current={index,rule:listed?listed.text:`**${paragraph![2]!.trim()}**${paragraph![3]!}`.trim()};found.push(current);blank=false;
      // A `**N. Title.**` paragraph reads as `N. **Title.**`, as it does in the section.
      above={index,indent:listed?.indent??0,content:listed?.content??`${index}. `.length,titled:true};
    }else if(/^#{1,6}\s/.test(line)||item)current=above=undefined;
    else if(!line.trim())blank=true;
    // After an empty line, only what stands under an item's text still belongs to it.
    else if(blank&&above&&indentOf(line)<above.content)current=above=undefined;
    else if(current)current.rule+=' '+line.trim();
  }
  const invalid:string[]=[];
  for(const item of found){
    const {rule,scope,bad}=readScope(item.rule);
    item.rule=rule;
    if(scope)item.scope=scope;
    if(bad)invalid.push(`${item.index} (${bad})`);
  }
  const sorted=[...found].sort((a,b)=>a.index-b.index),invariants:Invariant[]=[],duplicate=new Set<number>();
  for(const item of sorted)if(invariants.at(-1)?.index===item.index)duplicate.add(item.index);else invariants.push(item);
  const have=new Set(invariants.map(item=>item.index)),top=invariants.at(-1)?.index??0;
  const missing=Array.from({length:top},(_,index)=>index+1).filter(index=>!have.has(index));
  const problems=[missing.length?'missing '+missing.join(', '):'',duplicate.size?'duplicate '+[...duplicate].join(', '):''].filter(Boolean);
  return {invariants,...(problems.length?{warning:`ARCHITECTURE.md invariant numbering has gaps or duplicates: ${problems.join('; ')}.`}:{}),
    ...(invalid.length?{scopeWarning:`ARCHITECTURE.md invariant scope is not a list of repository paths: ${invalid.join('; ')}. `+
      'Those invariants apply to every ticket until fixed. Write `scope:` with directories ending in `/` and exact file paths.'}:{})};
}

/** A line of its own: `scope: src/billing/, src/ledger/` under an invariant. */
const SCOPE_LINE=/^[ \t]*scope:[ \t]*(.*)$/gm,SCOPE_OPEN='\uE000',SCOPE_CLOSE='\uE001';
const SCOPE_TOKEN=new RegExp(`\\s*${SCOPE_OPEN}([^${SCOPE_CLOSE}]*)${SCOPE_CLOSE}`,'g');
/**
 * An invariant's rule text without its `scope:` lines, and the paths they list, read like affected-check paths: a directory
 * ends in `/` (`dir/**` means the same), any other path names one file. Anything else (another glob, an absolute or
 * parent path, an empty list) is `bad`, and the invariant stays global so a mistake never lets a ticket skip it.
 */
function readScope(text:string):{rule:string;scope?:string[];bad?:string}{
  const lists:string[]=[];
  const stripped=text.replace(SCOPE_TOKEN,(_token,list:string)=>{lists.push(list);return ' ';});
  if(!lists.length)return {rule:text};
  // One comma-separated list of single paths. A sentence that happens to start a line with `scope:` stays text, without a warning.
  const entries=lists.flatMap(list=>list.split(',')).map(entry=>entry.trim().replace(/^`(.*)`$/,'$1').replace(/[.;]$/,''));
  const paths=entries.filter(Boolean).map(path=>path.endsWith('/**')?path.slice(0,-2):path);
  const asText=text.replace(SCOPE_TOKEN,(_token,list:string)=>` scope: ${list}`).trim();
  if(paths.some(path=>/\s/.test(path)))return {rule:asText};
  const bad=paths.filter(path=>/`/.test(path)||!validRepositoryPath(path)||/[*?[\]{}]/.test(path));
  if(!paths.length||bad.length)return {rule:asText,bad:bad.length?bad.join(', '):'empty scope'};
  return {rule:stripped.replace(/ {2,}/g,' ').trim(),scope:[...new Set(paths)]};
}

/** The numbered rules of a checkout's ARCHITECTURE.md by name: the bold title, or the start of a rule without one. */
export const numberedRules=(repo:string)=>ruleNames(readMarkdown(join(repo,'ARCHITECTURE.md'))??'');
export const ruleNames=(markdown:string)=>namedRules(documentInvariants(markdown).invariants);
export const namedRules=(invariants:readonly Pick<Invariant,'index'|'rule'>[])=>invariants
  .map(({index,rule})=>({index,name:/^\*\*[^*]+\*\*/.exec(rule)?.[0]??rule.slice(0,120)}));

/**
 * An approved change names a rule by its number at planning, and adding or removing a rule shifts the numbers after it (#1048).
 * Returns the approved rules' numbers in `current`, and the names of the approved rules that are gone: their approval must not
 * pass to the rule that now has the number. `rewritten` are the numbers the plan itself may have given new text by now: an unknown
 * rule with such a number is that text.
 */
export function currentRuleNumbers(approved:readonly number[],planned:ReturnType<typeof numberedRules>,current:ReturnType<typeof numberedRules>,
  rewritten:readonly number[]=[]):{numbers:number[];gone:string[]}{
  const numbers:number[]=[],gone:string[]=[];
  for(const index of approved){
    const name=planned.find(rule=>rule.index===index)?.name,here=current.find(rule=>rule.index===index);
    const same=name===undefined||here?.name===name?index:current.find(rule=>rule.name===name)?.index;
    if(same!==undefined)numbers.push(same);
    else if(here&&rewritten.includes(index)&&!planned.some(rule=>rule.name===here.name))numbers.push(index);
    else gone.push(name!);
  }
  return {numbers:[...new Set(numbers)],gone};
}

const moduleDirectory='docs/invariants';
type RuleFile={source:string;text:string};

function worktreeModules(root:string):RuleFile[]{
  // No rule directory (even under a linked docs folder) means no named rules; only a rule directory reached through a link is refused.
  if(!lstatSync(join(root,moduleDirectory),{throwIfNoEntry:false}))return [];
  for(const name of ['docs',moduleDirectory]){
    const stat=lstatSync(join(root,name));
    if(stat.isSymbolicLink())throw Error('Cannot read invariant modules through a link: '+name);
    if(!stat.isDirectory())return [];
  }
  return readdirSync(join(root,moduleDirectory)).filter(name=>/\.md$/i.test(name)).sort().map(name=>{
    const source=moduleDirectory+'/'+name,path=join(root,source);
    if(!lstatSync(path).isFile())throw Error('Expected a regular invariant file: '+source);
    return {source,text:readFileSync(path,'utf8')};
  });
}

/**
 * A rule file split at its `## ID` headings; a `##` line inside fenced code stays part of the rule. Each part keeps the
 * 1-based line of its heading. Text before the first heading (a `# Title` and intro prose) is not a rule (public #86).
 */
function ruleSections(text:string):{intro:string[];parts:{line:number;text:string}[]}{
  const sections:{line:number;lines:string[]}[]=[{line:0,lines:[]}];
  let fence:string|undefined;
  text.replace(/^\uFEFF/,'').replaceAll('\r\n','\n').split('\n').forEach((line,at)=>{
    const opening=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1],closing=/^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
    if(!fence&&opening)fence=opening;
    else if(fence&&closing&&closing[0]===fence[0]&&closing.length>=fence.length)fence=undefined;
    const heading=!fence&&/^##[ \t]+(.*)$/.exec(line);
    if(heading)sections.push({line:at+1,lines:[heading[1]!]});else sections.at(-1)!.lines.push(line);
  });
  const [intro,...parts]=sections;
  return {intro:intro!.lines,parts:parts.map(({line,lines})=>({line,text:lines.join('\n')}))};
}

/**
 * The first line that looks like a mistyped rule heading (`##LEDGER-001`, `### LEDGER-001`, ` ## LEDGER-001`) outside fenced code,
 * with its 1-based file line; `offset` is the file line just before `lines`.
 */
function misformedHeading(lines:readonly string[],offset:number,levels='2,6'):{line:number;text:string}|undefined{
  const heading=new RegExp(`^ {0,3}#{${levels}}[ \\t]*[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\\d+[ \\t]*$`);
  let fence:string|undefined;
  for(const [at,line] of lines.entries()){
    const opening=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1],closing=/^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
    if(!fence&&opening){fence=opening;continue;}
    if(fence){if(closing&&closing[0]===fence[0]&&closing.length>=fence.length)fence=undefined;continue;}
    if(heading.test(line))return {line:offset+at+1,text:line.trim()};
  }
}

/** A named rule's ID in docs/invariants, such as `LEDGER-001`. */
export const NAMED_INVARIANT_ID=/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+$/;
/** The stable verdict number of a named rule: one plus the first six SHA-256 bytes of its ID as a big-endian integer. */
export const namedInvariantIndex=(id:string)=>1+createHash('sha256').update(id).digest().readUIntBE(0,6);

/** The named rules of `docs/invariants/*.md`; any invalid file throws, so a partial rule set is never supplied. */
function moduleRules(modules:RuleFile[],used:Map<number,string>,warnings:string[]):Invariant[]{
  const invariants:Invariant[]=[];
  for(const {source,text} of modules){
    const {intro,parts}=ruleSections(text);
    // A title and intro prose before the first rule are allowed and ignored; the error names the real cause (public #86).
    // A mistyped heading after the first rule would otherwise fold that rule's text silently into the rule above it.
    const misformed=misformedHeading(intro,0)??parts.map(part=>misformedHeading(part.text.split('\n').slice(1),part.line,'1,6')).find(Boolean);
    if(misformed)throw Error(`${source} line ${misformed.line}: "${misformed.text.slice(0,80)}" is not an invariant heading; write it as "## ${misformed.text.replace(/^#+\s*/,'').slice(0,60)}".`);
    if(!parts.length)throw Error(`${source} has no invariant headings: start each invariant with a line such as "## LEDGER-001".`);
    for(const part of parts){
      const [heading,...lines]=part.text.split('\n'),id=heading!.trim();
      if(!NAMED_INVARIANT_ID.test(id))throw Error(`Invalid invariant ID in ${source} line ${part.line}: "## ${id.slice(0,80)}" must be an uppercase ID ending in a hyphen and digits, such as LEDGER-001.`);
      const index=namedInvariantIndex(id);
      if(used.has(index))throw Error('Duplicate invariant ID or index collision: '+id+' in '+source+' and '+used.get(index));
      used.set(index,source);
      const body=lines.join('\n').replace(SCOPE_LINE,(_line,list:string)=>SCOPE_OPEN+list.trim()+SCOPE_CLOSE);
      const {rule,scope,bad}=readScope(body.replace(/\s+/g,' ').trim());
      if(!rule)throw Error('Empty invariant '+id+' in '+source);
      if(bad)warnings.push(source+' '+id+' has invalid scope '+bad+' and applies to every ticket.');
      invariants.push({index,id,source,rule:'**'+id+'** '+rule,...(scope?{scope}:{})});
    }
  }
  return invariants;
}

/** The rules that one file records, as agents and reviewers get them. None when it cannot be read: then none of them is supplied. */
export function rulesOfFile(source:string,text:string):Invariant[]{
  if(/^architecture\.md$/i.test(source))return documentInvariants(text).invariants;
  try{return text?moduleRules([{source,text}],new Map(),[]):[];}catch{return [];}
}

/**
 * Numbered and named decisions; named ones keep the numeric verdict protocol across edits, reordering and file moves.
 * `modules` throwing (a link, an invalid file) keeps the numbered rules and reports the error as `moduleError`.
 */
function collectRules(document:string|undefined,modules:()=>RuleFile[]){
  const {invariants,warning,scopeWarning}=documentInvariants(document??'');
  const warnings=[warning,scopeWarning].filter((line):line is string=>!!line);
  const used=new Map(invariants.map(item=>[item.index,'ARCHITECTURE.md']));
  let moduleError:string|undefined;
  try{const named:string[]=[];invariants.push(...moduleRules(modules(),used,named));warnings.push(...named);}
  catch(error){
    moduleError=(error as Error).message;
    warnings.push(`The named invariants in ${moduleDirectory}/ could not be read, so none of them is supplied until fixed: ${moduleError}`);
  }
  return {invariants,warnings,...(moduleError?{moduleError}:{})};
}

export function committedInvariants(cwd:string,commit:string):Invariant[]{
  return committedRules(cwd,commit).invariants;
}

/**
 * Why a commit's named rules in docs/invariants cannot be read, or undefined when they load (or there are none). A candidate that
 * changes those files and leaves them unreadable silently drops every named rule, so the Runner rejects it (public #86).
 * A failing Git command throws instead: it says nothing about the rules.
 */
export function committedRuleError(cwd:string,commit:string):string|undefined{
  return committedRules(cwd,commit).moduleError;
}

/** True for a changed path the named-rule reader reads: a Markdown file under docs/invariants/. */
export const isNamedRuleFile=(path:string)=>{
  const normal=path.replaceAll('\\','/');
  return normal.startsWith(moduleDirectory+'/')&&/\.md$/i.test(normal);
};

/** Every rule of a commit (numbered and named, full text) with the reader's warnings; `moduleError` when docs/invariants is unreadable. */
export function committedRules(cwd:string,commit:string){
  if(!/^[a-f\d]{7,64}$/i.test(commit))throw Error('Expected a commit.');
  const git=repositoryGit(cwd,installedGit(cwd));
  const entries=git(['ls-tree','-z',commit,'--',moduleDirectory+'/']).split('\0');
  const modules:RuleFile[]=[];
  let irregular:string|undefined;
  for(const entry of entries){
    if(!/\.md$/i.test(entry))continue;
    const match=/^100(?:644|755) blob ([a-f\d]+)\t(.+)$/s.exec(entry);
    if(!match){irregular??='Expected a regular invariant file.';continue;}
    modules.push({source:match[2]!,text:git(['cat-file','blob',match[1]!])});
  }
  const root=git(['ls-tree',commit,'--','ARCHITECTURE.md']);
  // An irregular rule file is a rule error (reported like an invalid file); Git failures above throw.
  return collectRules(root?git(['show',commit+':ARCHITECTURE.md']):undefined,()=>{if(irregular)throw Error(irregular);return modules;});
}

/** Where to find invariants with a mistaken scope: numbered ones by number, named ones by file and ID. */
function unknownScopes(items:readonly Invariant[]):string{
  const numbered=items.filter(item=>!item.id).map(item=>item.index);
  return [...(numbered.length?[`ARCHITECTURE.md invariant ${numbered.join(', ')}`]:[]),
    ...items.filter(item=>item.id).map(item=>`${item.source} ${item.id}`)].join(', ');
}

/** The rule applies to the ticket: it is global, or one of the ticket's changed paths is in its scope. */
export const invariantApplies=(item:Invariant,changed:readonly string[])=>
  !item.scope||changed.some(path=>item.scope!.some(pattern=>pathMatches(path,pattern)));

/** An invariant's own first words: its bold title, else its first sentence. A named one's ID stands before them in the text. */
export function invariantTitle({id,rule}:Pick<Invariant,'id'|'rule'>):{lead:string;title:string}{
  const lead=id&&rule.startsWith(`**${id}** `)?`**${id}** `:'',text=rule.slice(lead.length);
  return {lead,title:/^\*\*[^*]+\*\*/.exec(text)?.[0]??/^.*?[.!?](?=\s|$)/s.exec(text)?.[0]??text};
}

/** Invariants as a line each, their number or ID and their title, under the file that has their text. `titledInvariants` reads them back. */
function titlesByFile(items:readonly Invariant[]):Record<string,string[]>{
  const files:Record<string,string[]>={};
  for(const item of items)(files[item.source??'ARCHITECTURE.md']??=[]).push(`${item.id??item.index} ${invariantTitle(item).title}`);
  return files;
}

/** Up to this many characters of rule text, a planning turn gets every invariant in full; above it, a line each while the list stays readable. */
const PLANNING_INVARIANT_TEXT=8_000,PLANNING_INVARIANT_LIST=24_000;

/** The rules of the target branch; the folder's own only while there is no such commit. The folder can hold the owner's unfinished work. */
function targetRules(repo:string,target:string):{invariants:Invariant[];warnings:string[]}|undefined{
  let commit:string,root:string;
  try{
    const git=repositoryGit(repo,installedGit(repo));
    root=git(['rev-parse','--show-toplevel']).trim();
    commit=git(['rev-parse','--verify',`refs/heads/${target}^{commit}`]).trim();
  }catch{
    const {invariants=[],warnings=[]}=recordedArchitecture(repo)??{};
    return {invariants,warnings};
  }
  try{return committedRules(root,commit);}catch{return;}
}

/**
 * The invariants recorded on the target branch for a planning turn, by file and with their scopes. The contract tells the Orchestrator
 * to read them, but a small model skips that and then plans against one, which only the Verifier finds. Undefined when there are none.
 */
export function planningInvariants(repo:string,target:string):string|undefined{
  const {invariants=[],warnings=[]}=targetRules(repo,target)??{},trouble=warnings.map(line=>line.replace(/[^.!?]$/,'$&.')).join(' ');
  if(!invariants.length)return trouble?`Recorded invariants: ${trouble} Read them before you plan.`:undefined;
  const full=invariants.reduce((sum,item)=>sum+item.rule.length,0)<=PLANNING_INVARIANT_TEXT;
  const files=new Map<string,string[]>();
  for(const item of invariants){
    const {lead,title}=invariantTitle(item),source=item.source??'ARCHITECTURE.md',short=title.length>200?title.slice(0,199)+'…':title;
    files.set(source,[...files.get(source)??[],`- ${item.id??item.index} (${item.scope?.join(', ')??'everywhere'}): ${full?item.rule.slice(lead.length):short}`]);
  }
  const list=[...files].map(([source,lines])=>`${source}\n${lines.join('\n')}`).join('\n'),long=list.length>PLANNING_INVARIANT_LIST;
  return `Recorded invariants of this project${long?', by file':', each with the paths it covers'} (${full?'full text':
    `${long?'too many to list':'titles only'}: read the full text in its file for each one that the request can touch`}). `+
    'Hold the request, every criterion and each of your own assumptions, such as rounding, limits or defaults, against them. Where the request leaves a detail open, take what the invariant says; a request that contradicts one is a question for the owner.\n'+
    (long?[...files].map(([source,lines])=>`- ${source}: ${lines.length}`).join('\n'):list)+(trouble?`\n${trouble}`:'');
}

/** Below this size a reader takes the whole document; naming its parts would save nothing. */
const LONG_DOCUMENT=4_000;

/**
 * The parts of a long ARCHITECTURE.md by heading with their lines, such as `7-35`, except its Invariants: an agent has those already.
 * What else stands in that section is a part of its own, and parts under the same heading share one entry. Undefined, so that the whole
 * document is read, when the list lacks a line of that section.
 */
export function documentSections(text:string):Record<string,string>|undefined{
  if(text.length<LONG_DOCUMENT)return;
  const lines=text.replace(/\r?\n$/,'').split(/\r?\n/),starts:{line:number;title:string}[]=[];
  let fence:string|undefined;
  lines.forEach((line,at)=>{
    const mark=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if(mark&&!fence)fence=mark;
    else if(mark&&fence&&mark[0]===fence[0]&&mark.length>=fence.length)fence=undefined;
    const title=!fence&&/^##[ \t]+(.+?)[ \t#]*$/.exec(line)?.[1];
    if(title)starts.push({line:at+1,title});
  });
  const invariants=(title:string)=>/^(?:\d+\.\s*)?Invariants$/.test(title);
  const parts=[{line:1,title:'(before the first heading)'},...starts].map(({line,title},at)=>({line,title,end:(starts[at]?.line??lines.length+1)-1}));
  const listed=parts.filter(({title})=>invariants(title));
  if(listed.length!==1)return;
  // Text around the numbered invariants is not supplied: an introduction, and all from a subheading on.
  const [{line:heading,end:last}]=listed as [typeof parts[number]],own=lines.slice(heading,last),ruled=/^ {0,3}(?:\d+[.)]|\*\*\d+\.)\s/;
  const sub=own.findIndex(line=>/^#{1,3}\s/.test(line)),rest=sub<0?last+1:heading+sub+1,first=own.slice(0,rest-heading-1).findIndex(line=>ruled.test(line));
  // A repeated number or a nested list can keep an invariant from being read, and then the whole document is the only complete source.
  const bare=(value:string)=>value.replace(/[*\s]+/g,''),supplied=bare(documentInvariants(text).invariants.map(item=>item.rule).join(' '));
  if(first>=0&&own.slice(first,rest-heading-1).some(line=>!supplied.includes(bare(line.replace(SCOPE_LINE,'').replace(/^[ \t]*(?:\*\*)?\d+[.)][ \t]+/,'')))))return;
  const others=[{line:heading+1,title:'Invariants, introduction',end:first<0?rest-1:heading+first},{line:rest,title:'Invariants, from the first subheading',end:last}];
  const ranges:Record<string,string>={};
  for(const {line,title,end} of parts.flatMap(part=>part===listed[0]?others:[part])){
    if(!lines.slice(line-1,end).some(text=>text.trim()&&!/^#\s/.test(text)))continue;
    ranges[title]=(ranges[title]?ranges[title]+', ':'')+`${line}-${end}`;
  }
  return Object.keys(ranges).length?ranges:undefined;
}

function committedSections(cwd:string,commit:string):Record<string,string>|undefined{
  try{return documentSections(repositoryGit(cwd)(['show',commit+':ARCHITECTURE.md']));}catch{return;}
}

/** Every invariant a Developer's `architecture` names; the rule of one that it has only the title of is that title. */
export function developerInvariants(architecture:RecordedArchitecture|undefined):Invariant[]{
  return [...architecture?.invariants??[],...titledInvariants(architecture?.titles).map(({index,id,source,title})=>
    id?{index:namedInvariantIndex(id),id,source,rule:title}:{index:index!,rule:title})];
}

/** `titles`: the scoped invariants a Developer gets as a line each, by the file that has their text. */
export interface RecordedArchitecture {document?:string;/** The lines of a long document's parts, without its invariants, which are supplied. */sections?:Record<string,string>;decisions?:string;invariants?:Invariant[];titles?:Record<string,string[]>;warnings?:string[];moduleError?:string;
  outOfScope?:{count:number;titles:Record<string,string[]>;rule:string}}

/**
 * Paths to the target's recorded architecture and its invariants; undefined when the repository has none. A Developer starts with
 * the text of the global invariants and the titles of the scoped ones: which of those bind it depends on the paths it changes, and
 * `handInInvariants` compares them with its commit. Everyone else gets every text, and verification narrows the list to the
 * candidate's changes with `scopeVerifierArchitecture`.
 */
export function recordedArchitecture(workspace:string|undefined,role?:'developer'|'verifier'):RecordedArchitecture|undefined{
  if(!workspace)return;
  const document=join(workspace,'ARCHITECTURE.md'),decisions=join(workspace,'docs','adr');
  const text=readMarkdown(document);
  const {invariants,warnings,moduleError}=collectRules(text,()=>worktreeModules(workspace));
  // One that says no more than its title is given as it is.
  const titled=role==='developer'?invariants.filter(item=>{const {lead,title}=invariantTitle(item);return item.scope&&lead+title!==item.rule;}):[];
  const rules=invariants.filter(item=>!titled.includes(item));
  const sections=text!==undefined&&invariants.length?documentSections(text):undefined;
  const recorded:RecordedArchitecture={...(text!==undefined?{document}:{}),...(sections?{sections}:{}),...(rules.length?{invariants:rules}:{}),
    ...(titled.length?{titles:titlesByFile(titled)}:{}),...(warnings.length?{warnings}:{}),
    ...(moduleError?{moduleError}:{}),
    ...(hasDecisionRecords(decisions)?{decisions}:{})};
  return Object.keys(recorded).length?recorded:undefined;
}

const OUT_OF_SCOPE='These scoped invariants were left out: no changed path of the candidate is in their scope. Do not report them in `invariants`. If you notice the candidate violates one anyway, report it as a finding with its number or ID.';

/**
 * The invariants a candidate answers for: the global ones and each scoped one with a changed path in its scope, under their
 * numbers, and the omitted rest. A scope path that is a directory at the base counts as one even without its
 * `/`. A rule with a scope path that names nothing at the base or among the changes (a misspelling, wrong case, or a file
 * written with `/`) applies anyway, with a warning, so a mistaken scope never lets a ticket skip it.
 */
export function scopeInvariants(items:readonly Invariant[],changed:readonly string[],typeAt:(paths:string[])=>Map<string,string|undefined>)
  :{applies:Invariant[];omitted:Invariant[];files:Map<number,string[]>;warnings:string[]}{
  const scoped=items.filter(item=>item.scope);
  const types=typeAt(scoped.flatMap(item=>item.scope!.map(path=>path.replace(/\/$/,''))));
  const applies:Invariant[]=[],omitted:Invariant[]=[],unknown:Invariant[]=[],files=new Map<number,string[]>();
  for(const item of items){
    if(!item.scope){applies.push(item);continue;}
    const scope=item.scope.map(path=>!path.endsWith('/')&&types.get(path)==='tree'?path+'/':path);
    // Every scope path must name something: a directory, a file, or a changed path. One misspelt path could hide changes.
    const known=scope.every(path=>changed.some(file=>pathMatches(file,path))||
      (path.endsWith('/')?types.get(path.slice(0,-1))==='tree':types.get(path)==='blob'));
    if(!known)unknown.push(item);
    const matched=changed.filter(path=>invariantApplies({...item,scope},[path]));
    if(known&&!matched.length){omitted.push(item);continue;}
    applies.push(item);
    if(known)files.set(item.index,matched);
  }
  return {applies,omitted,files,warnings:unknown.length?[`${unknownScopes(unknown)} scope names a path that does not exist at the base or change here, so it applies to this ticket. Check the scope's spelling, case and trailing \`/\`.`]:[]};
}

/** `scopeInvariants` for the committed changes from base to candidate. A follow-up on a feature branch answers for the whole branch. */
function scopeToChange(items:readonly Invariant[],assignment:Record<string,unknown>|undefined,cwd:string,base:string,candidate:string){
  const integrationBase=(assignment?.target as {integrationBase?:unknown}|undefined)?.integrationBase;
  if(typeof integrationBase==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(integrationBase))base=integrationBase;
  return scopeInvariants(items,readAffectedPaths(cwd,base,candidate),paths=>pathTypesAt(cwd,base,paths));
}

/**
 * The scoped invariants a Developer's commit falls under, in full, and the `missing` ones among them: those whose text neither its
 * input nor an earlier hand-in (`given`) contained.
 */
export function handInInvariants(input:string,cwd:string,base:string,candidate:string,given:readonly Invariant[]=[]):{applied:Invariant[];missing:Invariant[]}{
  const scoped=committedInvariants(cwd,base).filter(item=>item.scope);
  const applied=scoped.length?reviewList(scopeToChange(scoped,suppliedAssignment(input),cwd,base,candidate)):[];
  return {applied,missing:applied.filter(({rule})=>!given.some(item=>item.rule===rule)&&!input.includes(JSON.stringify(rule)))};
}

/**
 * A Verifier input whose assignment carries only the invariants the candidate answers for (see `scopeInvariants`), each under
 * its number, plus the omitted ones in `architecture.outOfScope`. Changed paths are the committed changes from base to
 * candidate, both sides of a rename. All invariants stay when nothing is scoped, the diff cannot be read, or it was already
 * narrowed. The lines of `sections` are those of the candidate's document.
 */
export function scopeVerifierArchitecture(input:string,cwd:string,base:string,candidate:string):string{
  const assignment=suppliedAssignment(input);
  let architecture=assignment?.architecture as RecordedArchitecture|undefined;
  const {invariants}=suppliedInvariants(assignment);
  if(!architecture||architecture.outOfScope)return input;
  if(architecture.sections){
    // The candidate can have moved the lines, and the Verifier reads the candidate's document.
    const {sections:_,...rest}=architecture,sections=committedSections(cwd,candidate);
    architecture={...rest,...(sections?{sections}:{})};
    input=withAssignment(input,{...assignment!,architecture});
  }
  if(!invariants.some(item=>item.scope))return input;
  let narrowed;
  try{narrowed=scopeToChange(invariants,assignment,cwd,base,candidate);}
  catch{return input;}
  return withReviewList(input,assignment!,architecture,narrowed);
}

/** At most this many file names stand beside an invariant; above it, its scope is the shorter list. */
const NAMED_FILES=12;

/** The invariants that apply, each scoped one with the changed files that bring it in instead of its scope. */
const reviewList=({applies,files}:ReturnType<typeof scopeInvariants>):Invariant[]=>applies.map(item=>{
  const matched=files.get(item.index);
  if(!matched||matched.length>NAMED_FILES)return item;
  const {scope:_,...rest}=item;
  return {...rest,files:matched};
});

function withReviewList(input:string,assignment:Record<string,unknown>,architecture:RecordedArchitecture,narrowed:ReturnType<typeof scopeInvariants>):string{
  const {omitted}=narrowed,rules=reviewList(narrowed);
  const {invariants:_,...rest}=architecture,warnings=[...(architecture.warnings??[]),...narrowed.warnings];
  return withAssignment(input,{...assignment,architecture:{...rest,...(rules.length?{invariants:rules}:{}),...(warnings.length?{warnings}:{}),
    ...(omitted.length?{outOfScope:{count:omitted.length,titles:titlesByFile(omitted),rule:OUT_OF_SCOPE}}:{})}});
}

/**
 * The same list for the final review of a goal, whose changes are the ranges its tickets delivered. The input is unchanged when a
 * range cannot be read: every invariant then stays.
 */
export function scopeGoalReviewArchitecture(input:string,cwd:string,candidate:string,ranges:readonly {base:string;tip:string}[]):string{
  const assignment=suppliedAssignment(input),architecture=assignment?.architecture as RecordedArchitecture|undefined;
  const {invariants}=suppliedInvariants(assignment);
  if(!architecture||architecture.outOfScope||!ranges.length||!invariants.some(item=>item.scope))return input;
  try{
    const git=repositoryGit(cwd),commit=(name:string)=>git(['rev-parse','--verify',name+'^{commit}']).trim();
    const changed=[...new Set(ranges.flatMap(({base,tip})=>readAffectedPaths(cwd,commit(base),commit(tip))))];
    return withReviewList(input,assignment!,architecture,scopeInvariants(invariants,changed,paths=>pathTypesAt(cwd,candidate,paths)));
  }catch{return input;}
}

export function projectSteeringNotice(repo:string):string|undefined{
  const file=(name:string)=>{
    try{return statSync(join(repo,name)).isFile();}catch{return false;}
  };
  const architecture=file('ARCHITECTURE.md');
  let invariants=false;
  try{invariants=!!recordedArchitecture(repo)?.invariants?.length;}
  catch{/* The invariant text is unavailable. */}
  const missing=[
    ...(!architecture?[invariants?'ARCHITECTURE.md':'ARCHITECTURE.md with invariants']:!invariants?['invariants in ARCHITECTURE.md']:[]),
    ...['CONTEXT.md','GLOSSARY.md'].filter(name=>!file(name)),
    ...(!hasDecisionRecords(join(repo,'docs','adr'))?['docs/adr/']:[]),
    ...(!readLessons(repo)?[LESSONS_FILE]:[]),
  ];
  if(!missing.length)return;
  const checks=!architecture&&!invariants?' Architecture and invariant checks are inactive.':!invariants?' Invariant checks are inactive.':'';
  return `Missing steering documents (${missing.join(', ')}).${checks} Ask the Orchestrator for an Architecture intake to record them.`;
}
