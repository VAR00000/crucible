import {lstatSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {repositoryGit} from './affected-checks.ts';
import {isNamedRuleFile,recordedArchitecture} from './architecture.ts';
import type {Invariant} from './invariant-verdict.ts';

/** The Markdown files that agents are given or told to read, in any folder. Guides for people may explain an invariant again, and a decision record gives its reason. */
const AGENT_DOCUMENT=/(?:^|\/)(?:AGENTS|CLAUDE|REVIEW|CONTEXT|GLOSSARY)\.md$|^\.github\/copilot-instructions\.md$|^\.factory\/[^/]+\.md$/i;
/** A shorter sentence says too little to call its repetition a copy. */
const SENTENCE_WORDS=7;
/** The share of a sentence's three-word runs that a passage has to contain. */
const NEARLY=0.75;

export interface InvariantCopy {name:string;source:string;where:string;text:string;passage?:string}

const words=(text:string)=>text.replace(/\]\([^)]*\)/g,']').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
const runs=(text:string)=>{const list=words(text);return new Set(list.slice(2).map((_,at)=>list.slice(at,at+3).join(' ')));};
const contained=(part:Set<string>,whole:Set<string>)=>part.size?[...part].filter(run=>whole.has(run)).length/part.size:0;
const nameOf=(item:Invariant)=>item.id??'Invariant '+item.index;
/** The rule in its own words: without its ID and its `check:` and `review:` notes. */
const ownText=(item:Invariant)=>item.rule.replace(item.id?`**${item.id}** `:'','').replace(/\s(?:check|review):\s[\s\S]*$/,'');
/** The sentences long enough to compare; the first of all is the title. */
const sentences=(text:string,includeShort:boolean)=>text.split(/(?<=[.!?](?:\*\*)?)\s+/).map((sentence,at)=>({text:sentence,title:at===0,runs:runs(sentence),words:words(sentence)}))
  .filter(sentence=>sentence.words.length>=(includeShort?2:SENTENCE_WORDS)).map(({words:list,...sentence})=>({...sentence,long:list.length>=SENTENCE_WORDS,plain:list.join(' ')}));

/** A document's paragraphs and list items with their first line; fenced code is left out. */
function passages(text:string):{line:number;text:string}[]{
  const found:{line:number;text:string}[]=[];
  let fence:string|undefined,open=false;
  text.split(/\r?\n/).forEach((line,at)=>{
    const mark=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if(mark&&(!fence||mark[0]===fence[0]&&mark.length>=fence.length)){fence=fence?undefined:mark;open=false;return;}
    if(fence||!line.trim()){open=false;return;}
    if(!open||/^\s*(?:[-*+]|\d+[.)]|#{1,6}|\|)\s/.test(line)){found.push({line:at+1,text:line});open=true;}
    else found.at(-1)!.text+=' '+line.trim();
  });
  return found;
}

/**
 * The places that repeat a recorded invariant's text word for word or nearly so: another document, or a second invariant.
 * Naming an invariant with its title is a reference, not a copy. A copy in quite different words is not found.
 */
export function invariantCopies(invariants:readonly Invariant[],documents:readonly {path:string;text:string}[],includeShort=false):InvariantCopy[]{
  const copies:InvariantCopy[]=[];
  const known=invariants.map(item=>({item,text:ownText(item),runs:runs(ownText(item)),parts:sentences(ownText(item),includeShort),
    named:new RegExp(item.id?`\\b${item.id}\\b`:`\\binvariant ${item.index}\\b`,'i')}));
  for(const {path,text} of documents)for(const passage of passages(text)){
    const has=runs(passage.text),plain=includeShort?words(passage.text).join(' '):'';
    for(const {item,parts,named} of known){
      const copied=parts.find(part=>{
        if(part.long?contained(part.runs,has)<NEARLY:part.plain!==plain)return false;
        return !(part.title&&named.test(passage.text)&&(!includeShort||path!=='ARCHITECTURE.md'));
      });
      if(copied)copies.push({name:nameOf(item),source:item.source??'ARCHITECTURE.md',where:`${path}:${passage.line}`,text:copied.text,...(includeShort?{passage:passage.text}:{})});
    }
  }
  known.forEach((first,at)=>{
    for(const second of known.slice(at+1)){
      const [short,long]=first.runs.size<=second.runs.size?[first,second]:[second,first];
      const identical=includeShort&&first.parts.length>0&&first.text===second.text;
      if(identical||(short.runs.size>=SENTENCE_WORDS-2&&contained(short.runs,long.runs)>=NEARLY))
        copies.push({name:nameOf(first.item),source:first.item.source??'ARCHITECTURE.md',where:`${second.item.source??'ARCHITECTURE.md'} ${nameOf(second.item)}`,...(includeShort?{text:first.text,passage:second.text}:{text:second.text})});
    }
  });
  return copies;
}

/** `crucible architecture copies [directory]`: names each repeated invariant with both places. It changes nothing. */
export function invariantCopiesCheck(directory:string|undefined):number{
  try{
    const root=resolve(directory??'.'),recorded=recordedArchitecture(root);
    if(recorded?.moduleError)throw Error(recorded.moduleError);
    const invariants=recorded?.invariants??[];
    if(!invariants.length)throw Error(`No recorded invariants in ${root}.`);
    const documents=repositoryGit(root)(['ls-files','-z']).split('\0').filter(path=>AGENT_DOCUMENT.test(path)&&!isNamedRuleFile(path))
      // A deleted file has no text, and a link such as CLAUDE.md to AGENTS.md repeats nothing.
      .filter(path=>lstatSync(join(root,path),{throwIfNoEntry:false})?.isFile())
      .map(path=>({path,text:readFileSync(join(root,path),'utf8')}));
    const copies=invariantCopies(invariants,documents);
    if(!copies.length){writeFileSync(1,`Each of the ${invariants.length} invariants stands in one place.\n`);return 0;}
    writeFileSync(2,copies.map(({name,source,where,text})=>`${name} (${source}) is repeated at ${where}: "${text.length>160?text.slice(0,159)+'…':text}"\n`).join('')+
      'Keep the text in one place. Elsewhere name the invariant and add only what is new there.\n');
    return 1;
  }catch(error){
    writeFileSync(2,(error instanceof Error?error.message:String(error))+'\n');
    return 1;
  }
}
