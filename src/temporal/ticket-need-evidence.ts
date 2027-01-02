import {execFile} from 'node:child_process';
import {setImmediate} from 'node:timers/promises';
import {promisify} from 'node:util';
import {searchCodebaseMemoryLocations} from '../memory/codebase-memory.ts';
import {ticketEvidencePath} from '../guard/mvp-read-shell.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {installedGit} from '../platform/windows-long-paths.ts';

const execute=promisify(execFile);
const maxFiles=8,fileBytes=4_000,filesBytes=9_000,evidenceBytes=12_000;
const excerptBytes=2_000,historyBytes=1_500,scanFileBytes=1_048_576,scanTotalBytes=4*scanFileBytes;
const nameSearchBytes=192_000,discoveryTermLimit=16;

interface SourceFile {path:string;text?:string;excerpt?:string;symbolExcerpt?:string;finding?:string}
interface Behavior {text:string;quoted:boolean;words:number}

const word="[\\p{L}\\p{M}\\p{N}]";
const apostrophe="['’]";
const wordRun=new RegExp(`${word}+(?:${apostrophe}${word}+)*`,'gu');
const beginsInsideWord=new RegExp(`(?<!${word})(?<!${word}${apostrophe})`,'u').source;
const endsInsideWord=new RegExp(`(?!${word}|${apostrophe}${word})`,'u').source;
const normalize=(text:string)=>text.replace(/[^\S\n]+/g,' ').toLowerCase();
const bareFilename=/[\p{L}\p{N}_][\p{L}\p{N}_.-]*\.[a-z][a-z0-9]{0,11}|\.[a-z][\w-]*|Dockerfile|Makefile|Procfile/iu;
const explicitFileSuffix=/\.(?:[cm]?[jt]sx?|css|csv|go|html?|jsonc?|md|ps1|py|rs|sh|sql|toml|txt|xml|ya?ml)$/i;
// Brackets and parentheses delimit path tokens in prose and Markdown alike.
const scopeTokens=[
  /(`[^`\r\n]{1,260}`|"[^"\r\n]{1,260}"|(?<![\p{L}\p{M}\p{N}])'[^\r\n]{1,260}?'(?![\p{L}\p{M}\p{N}]))/u,
  /(https?:\/\/[^\s()[\]<>"`']+)/,
  // Keep an adjacent bare continuation of a spaced Windows path together.
  // Leave intervening prose and explicitly dot-prefixed hints to the next match.
  /(?<!\S)\(?(?:[a-z]:[/\\]|\\\\)\S*(?<![.!?;:)])[ \t]+(?!\.\.?[/\\])[\p{L}\p{N}_.-]+[/\\]\S+/u,
  /(?<![^\s()[\]<>])(?![^\s()[\]<>]*["'`])[^\s()[\]<>]*[/\\][^\s()[\]<>]*/,
  new RegExp(`(?<![^\\s()[\\]<>])(?:${bareFilename.source})(?=$|[\\s()[\\]<>.!?,;:])`,'u'),
];
const scopeToken=new RegExp(scopeTokens.map(pattern=>pattern.source).join('|'),'giu');

const commonWords=new Set('about accept add after allow and before can change check code current does during each existing file files for from has have into keep located make must new only report require should show source support that the their them then this ticket tickets use when where which will with without'.split(' '));

function discoveryTerms(scopes:string[]){
  const terms=new Set<string>();
  for(const scope of scopes){
    const prose=scope.replace(scopeToken,(token,quoted:string|undefined,url:string|undefined)=>
      url||/[/\\]/.test(token)?' ':quoted?quoted.slice(1,-1):token)
      .replace(/\S*[/\\]\S*/g,' ');
    for(const word of prose.matchAll(/\b[a-zA-Z][a-zA-Z0-9_]{2,39}\b/g)){
      const term=word[0].toLowerCase();
      if(!commonWords.has(term))terms.add(term);
      if(terms.size===discoveryTermLimit)return [...terms];
    }
  }
  return [...terms];
}

function pinnedBlobPaths(listing:string){
  return listing.split('\0').slice(0,-1).flatMap(entry=>{
    const path=/^100[0-7]{3} blob [a-f0-9]+\t([^\0]+)$/u.exec(entry)?.[1];
    return ticketEvidencePath(path)?[path]:[];
  });
}

const relativePath=(hint:string)=>{
  const path=hint.replaceAll('\\','/').replace(/^\.\//,'');
  return ticketEvidencePath(path)?path:undefined;
};

function namedPath(token:string,delimited?:string){
  if(delimited)return delimited.startsWith('`')&&!/\s/u.test(delimited)?relativePath(delimited.slice(1,-1)):undefined;
  const hint=token.replace(/^\(/,'').replace(/[.!?,;:)]+$/,'');
  if(/[/\\]/.test(hint)&&/^[\p{L}\p{N}._/\\-]+$/u.test(hint))return relativePath(hint);
  if(token===hint&&bareFilename.test(hint))return relativePath(hint);
}

// Older quoted hints can still provide history for files absent at the pinned target.
const quotedPath=(text:string)=>{
  const hint=text.slice(1,-1);
  return /[/\\]|\.[a-z0-9]{1,12}$|^(?:Dockerfile|Makefile|Procfile)$/i.test(hint)?relativePath(hint):undefined;
};

const exportListStart='^[[:space:]]*export([[:space:]]+type)?[[:space:]]*(\\{|/\\*|//|$)';
const exportListLine=/^\s*export\b(?:\s+type\b)?\s*(?:\{|\/\*|\/\/|$)/;

export function namedExportExcerpt(text:string,label:string,keywords:string[]){
  // Each character has one reading (block comments end at their first */, line comments run to the line end), so a list without a closing brace fails in linear time.
  const lists=/^[^\S\n]*export\b(?:\s+type\b)?\s*\{((?:\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*(?![^\n])|[^{}\/]|\/(?![*/]))*)\}/gm;
  let best:{score:number;excerpt?:string}|undefined;
  for(const list of text.matchAll(lists)){
    const body=list[1]!.replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g,' ');
    const specifiers=/(?:^|,)\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*(?=,|$)/g;
    for(const entry of body.matchAll(specifiers)){
      const name=(entry[2]??entry[1]!).toLowerCase();
      const score=keywords.filter(keyword=>name.includes(keyword)).length;
      if(score<=(best?.score??0))continue;
      const line=text.slice(0,list.index).split('\n').length;
      const excerpt=`${label}:${line}:${list[0]}`;
      best={score,excerpt:Buffer.byteLength(excerpt)<=excerptBytes?excerpt:undefined};
    }
  }
  return best;
}

function addProse(hints:Map<string,Behavior>,text:string){
  const words=[...text.matchAll(wordRun)];
  for(let i=0;i<words.length;i++){
    const first=words[i]!;
    let span=first[0];
    for(let j=i+1;j<Math.min(i+16,words.length);j++){
      const previous=words[j-1]!,next=words[j]!;
      if(/\S/u.test(text.slice(previous.index+previous[0].length,next.index)))break;
      span+=' '+next[0];
      if(span.length>100)break;
      if(span.length>=9){
        const literal=span.toLowerCase();
        hints.set('prose:'+literal,{text:literal,quoted:false,words:j-i+1});
      }
    }
  }
}

function rank(a:Behavior,b:Behavior){
  return Number(b.quoted)-Number(a.quoted)||b.words-a.words||b.text.length-a.text.length;
}

function excerptAt(raw:string,normalized:string,offset:number,length:number,label:string,fits:(excerpt:string)=>boolean){
  let line=1,rawStart=0;
  for(let newline=normalized.indexOf('\n');newline>=0&&newline<offset;newline=normalized.indexOf('\n',newline+1)){
    line++;
    rawStart=raw.indexOf('\n',rawStart)+1;
  }
  const rawEnd=raw.indexOf('\n',rawStart);
  const sourceLine=raw.slice(rawStart,rawEnd<0?undefined:rawEnd).replace(/\r$/,'');
  const prefix=`${label}:${line}:`;
  if(sourceLine.length<=excerptBytes&&fits(prefix+sourceLine))return prefix+sourceLine;

  const column=offset-normalized.lastIndexOf('\n',offset)-1;
  let position=0,start=0,end=0;
  for(const unit of sourceLine.matchAll(/[^\S\n]+|./gu)){
    const previous=position;
    position+=normalize(unit[0]).length;
    if(previous<=column&&position>column)start=unit.index;
    if(position>=column+length){
      end=unit.index+unit[0].length;
      break;
    }
  }
  for(const context of [256,0]){
    const excerpt=prefix+sourceLine.slice(Math.max(0,start-context),end+context);
    if(fits(excerpt))return excerpt;
  }
}

async function rankedExcerpt(raw:string,truncated:boolean,hints:Map<string,Behavior>,label:string,
  fits:(excerpt:string)=>boolean,active:()=>boolean){
  const normalized=normalize(raw);
  let best:{hint:Behavior;offset:number;excerpt:string}|undefined;
  let count=0;
  for(const hint of [...hints.values()].sort(rank)){
    if(!active()||(best&&rank(best.hint,hint)<0))break;
    if(count++%32===0){
      await setImmediate();
      if(!active())break;
    }
    // Prose spans contain only word characters, apostrophes and spaces.
    const matches=hint.quoted?undefined:new RegExp(beginsInsideWord+hint.text+endsInsideWord,'gu');
    let offset=matches?(matches.exec(normalized)?.index??-1):normalized.indexOf(hint.text);
    while(offset>=0&&(!best||offset<best.offset)){
      // The final word may continue in bytes beyond the scan limit.
      if(matches&&truncated&&offset+hint.text.length>=normalized.length)break;
      const excerpt=excerptAt(raw,normalized,offset,hint.text.length,label,fits);
      if(excerpt){
        best={hint,offset,excerpt};
        break;
      }
      if(!active())break;
      if(matches)matches.lastIndex=offset+1;
      offset=matches?(matches.exec(normalized)?.index??-1):normalized.indexOf(hint.text,offset+1);
    }
  }
  return best?.excerpt;
}

/** Collect bounded source evidence before the probe spends its first model request. */
export async function collectTicketNeedEvidence(cwd:string,target:string,brief:string,tracker:string,signal:AbortSignal,indexEnabled:boolean){
  const deadline=Date.now()+6_000;
  const executable=installedGit(cwd);
  const env=projectGitEnvironment(process.env,{GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'});
  const active=()=>!signal.aborted&&Date.now()<deadline;
  const runGit=async(maxBuffer:number,...args:string[])=>{
    const timeout=Math.min(2_000,deadline-Date.now());
    if(timeout<=0||signal.aborted)return;
    try{
      const {stdout}=await execute(executable,['-c','core.longpaths=true','--no-replace-objects','--no-lazy-fetch',
        '--literal-pathspecs',...args],{cwd,env,signal,windowsHide:true,timeout,maxBuffer,encoding:'buffer'});
      return {stdout,truncated:false};
    }catch(error){
      const code=(error as NodeJS.ErrnoException).code;
      if(code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        return {stdout:(error as {stdout:Buffer}).stdout,truncated:true};
    }
  };
  const git=async(maxBuffer:number,...args:string[])=>{
    const result=await runGit(maxBuffer,...args);
    return result?.truncated?null:result?.stdout.toString('utf8');
  };
  const named=new Map<string,Map<string,Behavior>>(),terms=new Set<string>(),unlocatedTerms=new Set<string>(),symbols=new Set<string>();
  const scopes=[...brief.split('\n'),...tracker.split('\n')];
  const candidates=new Set<string>(),possibleFiles=new Set<string>();
  for(const scope of scopes){
    if(!active()||candidates.size===maxFiles)break;
    for(const [token,delimited] of scope.matchAll(scopeToken)){
      // Conventional file suffixes also identify bare names for files a ticket asks to create.
      const path=delimited?quotedPath(delimited):/[/\\]/.test(token)||explicitFileSuffix.test(token)?namedPath(token):undefined;
      if(path)candidates.add(path);
      else if(possibleFiles.size<maxFiles){
        const path=namedPath(token,delimited);
        if(path)possibleFiles.add(path);
      }
      if(candidates.size===maxFiles)break;
    }
  }
  // Bare filename shapes and backticked identifiers can also be prose or symbols.
  const hints=new Set([...candidates,...possibleFiles].slice(0,maxFiles));
  const entries=hints.size?await git(filesBytes,'ls-tree','-z','--full-tree',target,'--',...hints):undefined;
  const pinnedPaths=new Set((entries??'').split('\0').flatMap(entry=>{
    const path=/^\d+ blob [a-f0-9]+\t(.*)$/u.exec(entry)?.[1];
    return path&&hints.has(path)?[path]:[];
  }));
  for(const path of pinnedPaths)candidates.add(path);
  const missingPaths=[...candidates].filter(path=>!pinnedPaths.has(path));
  const unresolved=[...hints].filter(path=>!candidates.has(path));
  if(unresolved.length){
    // Path history can include descendants. Require an exact changed file name.
    const listing=await runGit(historyBytes,'log','-3','--format=','--no-show-signature','--no-notes',
      '--no-renames','--ignore-submodules=none','--name-only','-z',target,'--',...unresolved);
    const changed=new Set((listing?.stdout.toString('utf8')??'').split('\0').slice(0,-1));
    for(const path of unresolved)if(changed.has(path))missingPaths.push(path);
  }
  const hasFileHints=candidates.size>0||missingPaths.length>0;
  for(const scope of scopes){
    if(!active())break;
    const localTerms=new Set<string>(),paths=new Set<string>(),quotes=new Set<string>();
    const prose=scope.replace(scopeToken,
      (token:string,delimited:string|undefined,url:string|undefined)=>{
        if(url)return '|';
        const path=namedPath(token,delimited);
        const pinned=path!==undefined&&pinnedPaths.has(path);
        if(pinned)paths.add(path);
        if(delimited){
          const quoted=delimited.slice(1,-1);
          if(quoted.length<=100){
            quotes.add(normalize(quoted).trim());
            if(!pinned&&quoted.length>=3)localTerms.add(quoted);
          }
        }
        return pinned||delimited?'|':token;
      });
    const symbolScope=scope.replace(scopeToken,(token,_delimited,url)=>url?' ':token);
    for(const match of symbolScope.matchAll(/\b[a-zA-Z][a-zA-Z0-9]*(?:[a-z][A-Z][a-zA-Z0-9]*|_[a-zA-Z0-9]+)\b/g)){
      symbols.add(match[0]);
      localTerms.add(match[0]);
    }
    for(const term of localTerms){
      terms.add(term);
      if(!paths.size)unlocatedTerms.add(term);
    }
    for(const path of paths){
      const forPath=named.get(path)??new Map<string,Behavior>();
      for(const quote of quotes)if(quote)forPath.set('quote:'+quote,{text:quote,quoted:true,words:[...quote.matchAll(wordRun)].length});
      addProse(forPath,prose);
      named.set(path,forPath);
    }
  }
  const grepPatterns=(words:Iterable<string>,limit=6)=>[...new Set(words)].slice(0,limit).flatMap(term=>['-e',term]);
  const patterns=grepPatterns(terms),symbolPatterns=grepPatterns(symbols);
  const discovered=new Map<string,string[]>();
  const exportExcerpts=new Map<string,string>();
  let scanRemaining=scanTotalBytes;
  if(!hasFileHints){
    const keywords=discoveryTerms(scopes);
    let indexed:Awaited<ReturnType<typeof searchCodebaseMemoryLocations>>;
    const indexTime=Math.min(1_500,deadline-Date.now());
    if(indexEnabled&&indexTime>0&&!signal.aborted&&keywords.length){
      indexed=await searchCodebaseMemoryLocations(cwd,keywords.join(' '),maxFiles*3,
        AbortSignal.any([signal,AbortSignal.timeout(indexTime)]));
      if(indexed?.length){
        const paths=[...new Set(indexed.map(hit=>hit.path).filter(ticketEvidencePath))];
        const listing=paths.length?await git(nameSearchBytes,'ls-tree','-z','--full-tree',target,'--',...paths):undefined;
        const pinned=new Set(pinnedBlobPaths(listing??''));
        for(const {path,symbol} of indexed){
          if(!pinned.has(path))continue;
          const names=discovered.get(path)??[];
          if(/^[a-zA-Z_$][\w$]{2,99}$/.test(symbol))names.push(symbol);
          discovered.set(path,names);
        }
        if(!discovered.size)indexed=undefined;
      }
    }
    if(indexed===undefined&&active()&&keywords.length){
      // One name search against the pinned tree. Inspect declarations and named export lists.
      const keyword=new Set(keywords),identifier=`[[:alnum:]_$]*(${keywords.join('|')})[[:alnum:]_$]*`;
      const declaration='^[[:space:]]*(export[[:space:]]+((default|declare|async|abstract)[[:space:]]+)*'+
        '(function([[:blank:]]*\\*[[:blank:]]*|[[:blank:]]+)|'+
        '(class|const|let|var|interface|type|enum|namespace)[[:space:]]+)|'+
        '(module\\.)?exports\\.|pub[[:space:]]+(fn|struct|enum|trait|type|const|static|mod)[[:space:]]+)';
      const [tree,exports]=await Promise.all([
        runGit(nameSearchBytes,'ls-tree','-r','-z','--full-tree',target),
        runGit(nameSearchBytes,'grep','--no-color','--no-textconv','--full-name','-I','-n','-z','-i','-E',
          '-e',declaration+identifier,'-e',exportListStart,target,'--'),
      ]);
      const ranked=pinnedBlobPaths(tree?.stdout.toString('utf8')??'').flatMap(path=>{
        const stem=path.slice(path.lastIndexOf('/')+1).replace(/\.[^.]+$/,'');
        const words=new Set([stem.toLowerCase(),...stem.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/)]);
        const score=[...words].filter(word=>keyword.has(word)).length;
        return score?[{path,score}]:[];
      }).sort((a,b)=>b.score-a.score);
      for(const {path} of ranked.slice(0,maxFiles))discovered.set(path,[]);
      const listPaths=new Set<string>();
      for(const [,object,line,source] of (exports?.stdout.toString('utf8')??'').matchAll(/([^\0]+)\0([0-9]+)\0([^\n]*)\n/g)){
        if(!active())break;
        if(!object?.startsWith(target+':'))continue;
        const path=object.slice(target.length+1);
        if(!ticketEvidencePath(path))continue;
        if(exportListLine.test(source!)){
          listPaths.add(path);
          continue;
        }
        if(!discovered.has(path)&&discovered.size===maxFiles)continue;
        discovered.set(path,[]);
        const excerpt=`${object}:${line}:${source}`;
        if(!exportExcerpts.has(path)&&Buffer.byteLength(excerpt)<=excerptBytes)exportExcerpts.set(path,excerpt);
      }
      for(const path of listPaths){
        if(!active()||!scanRemaining)break;
        if(exportExcerpts.has(path)||(!discovered.has(path)&&discovered.size===maxFiles))continue;
        const blob=await runGit(Math.min(scanRemaining,scanFileBytes),'cat-file','blob',`${target}:${path}`);
        if(!blob)continue;
        scanRemaining-=blob.stdout.length;
        const match=namedExportExcerpt(blob.stdout.toString('utf8'),`${target}:${path}`,keywords);
        if(!match)continue;
        discovered.set(path,[]);
        if(match.excerpt)exportExcerpts.set(path,match.excerpt);
      }
    }
    if(!discovered.size)return;
  }
  const files:SourceFile[]=[];
  let bytes=0;
  const add=async(path:string)=>{
    const result=await git(fileBytes,'cat-file','blob',`${target}:${path}`);
    const text=typeof result==='string'&&!result.includes('\u0000')?result:undefined;
    const file:SourceFile={path};
    if(text!==undefined)file.text=text;
    else {
      file.finding=result===null?'The file exceeds the 4,000-byte read limit.':'The file could not be read as text at the target.';
      if(result===null){
        const hints=named.get(path);
        let excerpt=exportExcerpts.get(path);
        if(hints?.size&&scanRemaining===0)file.finding+=' The collection reached its literal search byte limit.';
        if(hints?.size&&scanRemaining>0){
          const blob=await runGit(Math.min(scanRemaining,scanFileBytes),'cat-file','blob',`${target}:${path}`);
          if(blob){
            scanRemaining-=blob.stdout.length;
            if(blob.truncated)file.finding+=' The literal search reached its byte limit.';
            if(!blob.stdout.includes(0)){
              const text=new TextDecoder('utf-8',{ignoreBOM:true}).decode(blob.stdout,{stream:blob.truncated});
              const fits=(value:string)=>Buffer.byteLength(value)<=excerptBytes&&
                bytes+Buffer.byteLength(JSON.stringify({...file,excerpt:value}))<=filesBytes;
              excerpt=await rankedExcerpt(text,blob.truncated,hints,`${target}:${path}`,fits,active);
            }
          }
        }
        if(excerpt)file.excerpt=excerpt;
        const foundSymbols=discovered.get(path);
        const exact=foundSymbols?.length?grepPatterns([...foundSymbols,...terms]):excerpt?symbolPatterns:patterns;
        if(exact.length){
          const match=await git(excerptBytes,'grep','--no-color','--no-textconv','--full-name','-I','-n','-F','-C','2',...exact,target,'--',path);
          if(match){
            if(!excerpt)file.excerpt=match;
            else if(bytes+Buffer.byteLength(JSON.stringify({...file,symbolExcerpt:match}))<=filesBytes)
              file.symbolExcerpt=match;
          }
        }
      }
    }
    const size=Buffer.byteLength(JSON.stringify(file));
    if(bytes+size>filesBytes)return false;
    files.push(file);
    bytes+=size;
    return true;
  };
  for(const path of [...named.keys()].slice(0,maxFiles))if(!await add(path))break;
  for(const path of [...discovered.keys()].slice(0,maxFiles))if(!active()||!await add(path))break;
  // Keep the existing behavior search for named tickets, including hints that need path history.
  const search=files.some(file=>file.text!==undefined||file.excerpt)?grepPatterns(unlocatedTerms):patterns;
  let searchExceeded=false;
  if(hasFileHints&&files.length<maxFiles&&search.length){
    const hits=await git(3_000,'grep','--full-name','-I','-l','-z','-F',...search,target,'--');
    searchExceeded=hits===null;
    for(const hit of (hits??'').split('\0').slice(0,maxFiles)){
      if(files.length===maxFiles)break;
      const path=hit.slice(target.length+1);
      if(hit.startsWith(target+':')&&ticketEvidencePath(path)&&!named.has(path)&&!await add(path))break;
    }
  }
  const needsHistory=files.some(file=>file.finding)||/\b(?:regression|revert(?:ed)?|renamed|superseded|previously)\b/i.test(brief);
  const relevant=new Set(needsHistory?files.map(file=>file.path):[]);
  // Deleted and renamed paths can still have history at the pinned commit.
  for(const path of missingPaths)relevant.add(path);
  const history=relevant.size
    ?await git(historyBytes,'log','-3','--format=%h %s','--no-show-signature','--no-notes',target,'--',...relevant)
    :undefined;
  const source={files,...(history?{history}:{}),...(named.size>files.length||Date.now()>=deadline||searchExceeded
    ?{finding:'The evidence search reached its limit before all candidate files could be read.'}
    :!files.length?{finding:'The ticket did not identify files or behavior terms that could be located at the target.'}:{})};
  // Git caps raw output. JSON escaping can increase the size of the history.
  if(Buffer.byteLength(JSON.stringify(source))<=evidenceBytes)return source;
  return {...source,history:undefined};
}
