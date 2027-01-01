import {posix} from 'node:path';
import {marked,type Token} from 'marked';
import {installedGit} from '../platform/windows-long-paths.ts';
import {repositoryBytes,repositoryGit} from './affected-checks.ts';
import {committedRules} from './architecture.ts';
import {invariantCopies} from './invariant-copies.ts';
import {ontology,relationships,slug,type Entity} from './knowledge-ontology.ts';

export {ontology};
type Kind=Entity|'Document';
interface Node {id:string;type:Kind;name:string;owner:string;path:string;text:string;scope?:string[];verification?:'named'|'review';property?:boolean;historical?:boolean;change?:'added'|'changed'|'removed';planned?:boolean;affected?:boolean}
interface Edge {from:string;to:string;kind:string;change?:'added'|'removed'}
interface Finding {id:string;level:'block'|'review'|'warn';message:string;comparison?:{rule:string;passage:string}}
export interface Graph {commit:string;base?:string;plannedPaths?:string[];changedPaths?:string[];nodes:Node[];edges:Edge[];findings:Finding[]}
const project='project';
const normal=(s:string)=>s.replace(/[*_`]/g,'').trim().replace(/\s+/g,' ').toLowerCase();
/** History repeats rules on purpose, so it is no copy to clean up. */
const HISTORY=/(?:^|\/)CHANGELOG\.md$/i;
/** Agents read their instructions on every ticket; the limit is generous. */
const INSTRUCTION_WORDS=2000;
const labels=new Set(relationships.map(r=>r.kind));
/** Bold leads inside a glossary entry that are no terms of their own. */
const NOTES=new Set(['example','examples','note','notes','avoid','see also','synonyms','not']);
/** `Supersedes:` at the start of a line or list item. */
const LABEL=/^\s*(?:[-*+]\s+|\d+[.)]\s+)?[*_]*([a-z][a-z -]*)[*_]*:[*_]*\s*$/i;
const entities=new Map(Object.entries({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',copy:'\u00a9',reg:'\u00ae',trade:'\u2122',mdash:'\u2014',ndash:'\u2013',hellip:'\u2026',middot:'\u00b7',bull:'\u2022',rarr:'\u2192',larr:'\u2190',times:'\u00d7',szlig:'\u00df'}));
const accents=new Map(Object.entries({grave:'\u0300',acute:'\u0301',circ:'\u0302',tilde:'\u0303',uml:'\u0308',ring:'\u030a',caron:'\u030c',cedil:'\u0327'}));
/** Any other named character is a sign that no anchor holds, so it leaves nothing behind. */
const decoded=(text:string)=>text.replace(/&(?:#(\d{1,6})|#x([a-f0-9]{1,5})|([a-z]+\d*));/gi,(_,code?:string,hex?:string,name='')=>{
  if(code||hex)return String.fromCodePoint(code?Number(code):parseInt(hex!,16));
  const accent=accents.get(name.slice(1));
  return entities.get(name)??(accent?(name[0]!+accent).normalize('NFC'):'');
});
/** The words a reader sees, without the marks around them. */
const plain=(tokens:Token[]):string=>tokens.map(token=>
  'tokens' in token&&token.tokens?plain(token.tokens):'text' in token&&token.type==='codespan'?String(token.text):['text','escape'].includes(token.type)&&'text' in token?decoded(String(token.text)):'').join('');
/** HTML is read here for its words and anchors only, and never shown. A comment is passed over as a whole, so nothing in it counts. */
const outsideComments=(html:string,found:RegExp)=>[...html.matchAll(new RegExp(`<!--[\\s\\S]*?(?:-->|$)|${found.source}`,'gi'))].filter(match=>!match[0].startsWith('<!--'));
/** Headings written as HTML, with the words inside them. */
const htmlHeadings=(html:string)=>outsideComments(html,/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/).map(match=>
  decoded(outsideComments(match[2]!,/<[^>]*>|[^<]+|</).map(([part])=>/^<[^>]*>$/.test(part)?'':part).join('')).trim());
/** Every anchor that HTML declares, inline or in a block. */
const anchors=(html:string)=>outsideComments(html,/<[a-z][^>]*?\s(?:id|name)\s*=\s*["']?([^"'\s>]+)/).map(match=>match[1]!.toLowerCase());

/** Resolve once. Use object IDs rather than checkout paths, excluding symlinks and submodules. */
export function knowledge(repo:string,ref='HEAD'):Graph {
  const git=repositoryGit(repo,installedGit(repo));
  const commit=git(['rev-parse','--verify','--end-of-options',ref+'^{commit}']).trim();
  const files=new Map<string,string>(),paths=new Set<string>(),opaque=new Set<string>();
  const entries:{hash:string;path:string;size:number}[]=[];
  let total=0;
  for(const entry of git(['ls-tree','-rlz','--full-tree',commit]).split('\0')){
    const match=/^(\d+) \w+ ([a-f0-9]+)\s+(\d+|-)\t(.+)$/s.exec(entry);
    if(!match)continue;
    const hash=match[2]!,size=match[3]!,path=match[4]!;
    paths.add(path);
    for(let dir=posix.dirname(path);dir!=='.'&&!paths.has(dir);dir=posix.dirname(dir))paths.add(dir);
    // A link may point at a symlink or a submodule, or into one, but this reads neither.
    if(!match[1]!.startsWith('100')){opaque.add(path);continue;}
    if(!/^(?:[^/]+\.md|docs\/.+\.md|crucible\.json)$/i.test(path))continue;
    total+=Number(size);
    if(total>10_000_000||entries.length>=2000)throw Error('Project documentation exceeds the graph limit.');
    entries.push({hash,path,size:Number(size)});
  }
  if(entries.length){
    const data=repositoryBytes(repo,installedGit(repo))(['cat-file','--batch'],entries.map(e=>e.hash+'\n').join(''));
    let offset=0;
    for(const {hash,path,size} of entries){
      const end=data.indexOf(10,offset);
      if(end<0||data.toString('utf8',offset,end)!==hash+' blob '+size)throw Error('Cannot read the committed documentation.');
      offset=end+1;
      files.set(path,data.toString('utf8',offset,offset+size).replace(/^\uFEFF/,''));
      offset+=size+1;
    }
  }
  const rules=committedRules(repo,commit);
  const nodes=new Map<string,Node>(),edges:Edge[]=[],findings:Finding[]=[];
  const report=(id:string,message:string,level:Finding['level']='block')=>findings.push({id,message,level});
  const targets=new Map<string,string>();
  function add(id:string,type:Kind,name:string,owner:string,path:string,text='',scope?:string[]){
    const same=nodes.get(id);
    // One glossary may explain a word twice. Every other identity has one place.
    if(same){report(id,'Duplicate identity in '+path+' and '+same.path,type==='Term'&&same.path===path?'review':'block');return id;}
    nodes.set(id,{id,type,name,owner,path,text,scope});
    return id;
  }
  add(project,'Project','Project','','README.md',files.get('README.md'));
  function area(name:string,path:string,identity=slug(name)){
    const id='area:'+identity;
    if(!nodes.has(id))add(id,'Area',name,project,path);
    return id;
  }
  const pending:{from:string;path:string;kind:string;href:string;text:string}[]=[];
  const headings=new Set<string>();
  for(const [path,text] of files){
    if(path==='crucible.json')continue;
    const tokens=marked.lexer(text);
    const heading=tokens.find(t=>t.type==='heading'&&t.depth===1);
    const title=(heading?.type==='heading'?plain(heading.tokens??[]):posix.basename(path,'.md')).trim()||posix.basename(path,'.md');
    const adr=/^docs\/adr\/(\d+)-/.exec(path);
    let owner=project;
    if(/^docs\/(?:invariants|areas)\/[^/]+\.md$/.test(path)&&!path.endsWith('/global.md'))
      owner=area(title,path);
    const type:Kind=adr?'Decision':path==='README.md'?'Project':path==='AGENTS.md'?'Instruction':
      path.startsWith('docs/procedures/')?'Procedure':'Document';
    const root=type==='Project'?project:adr?'ADR-'+adr[1]:'doc:'+path;
    if(root!==project)add(root,type,title,owner,path,text);
    else if(heading)nodes.get(project)!.name=title;
    targets.set(path,path.startsWith('docs/areas/')?owner:root);
    let from=root,section='',current=owner;

    let pins:{id:string;again:boolean}[]=[],above='';
    function anchor(text:string){
      const key=path+'#'+slug(text);
      let anchor=key;
      for(let i=1;headings.has(anchor);i++)anchor=key+'-'+i;
      headings.add(anchor);
      targets.set(anchor,from);
      return anchor;
    }
    for(const token of tokens){
      if(token.type==='space')continue;
      // An anchor on a line of its own names the heading below it, or else just its place.
      const own=/^<a\s+(?:id|name)=["']([\w-]+)["']><\/a>$/i.exec(token.raw.trim())?.[1]?.toLowerCase();
      if(own){
        const again=targets.has(path+'#'+own);
        if(!again)targets.set(path+'#'+own,from);
        pins.push({id:own,again});
        continue;
      }
      const pinned=pins.at(-1)?.id,standing=pins;
      pins=[];
      if(token.type==='heading'){
        const name=plain(token.tokens??[]).trim(),depth=Number(token.depth);
        if(depth<=2){section=name;current=owner;}
        from=root;
        // A heading that is only a picture names nothing.
        if(!name)from=root;
        else if(path==='ARCHITECTURE.md'&&depth===3&&section==='Areas'){
          current=area(name,path,pinned??slug(name));
          from=current;
        }else if(path==='ARCHITECTURE.md'&&(depth===3&&section==='Components'||depth===4&&section==='Areas')){
          from=add('component:'+(pinned??(current===project?'':current.slice(5)+'/')+slug(name)),'Component',name,current,path);
        }else if(path==='docs/journeys.md'&&depth===2)from=add('journey:'+(pinned??slug(name)),'Journey',name,owner,path);
        else if(path.startsWith('docs/invariants/')&&depth===2)from=name;
        const derived=anchor(name);
        for(const {id,again} of standing){
          const explicit=path+'#'+id;
          if(explicit!==derived&&again)report(from,'Duplicate anchor '+explicit);
          targets.set(explicit,from);
          headings.add(explicit);
        }
      }
      if(path.endsWith('GLOSSARY.md')&&token.type==='paragraph'){
        const term=/^\*\*([^*]+)\*\*/.exec(token.raw)?.[1]?.replace(/:$/,'');
        // Each bounded context can give a term its own meaning.
        const context=posix.dirname(path).split('/').filter((part,i)=>part!=='.'&&(i||part!=='docs')).map(part=>slug(part)+'/').join('');
        if(term&&!NOTES.has(term.toLowerCase()))from=add('term:'+context+slug(term),'Term',term,owner,path);
      }
      const node=nodes.get(from);
      if(node&&from!==root&&node.path===path)node.text+=token.raw;
      if(token.type==='code')continue;
      // A label carries over to the links listed after it, on its line or in the list below it.
      const lead=token.type==='list'?above:'';
      above=token.type==='paragraph'?LABEL.exec(token.raw)?.[1]??'':'';
      let at=0,carried='',end=-1;
      void marked.walkTokens([token],(link:Token)=>{
        if(link.type==='html'){
          for(const id of anchors(link.raw))if(!targets.has(path+'#'+id))targets.set(path+'#'+id,from);
          for(const text of htmlHeadings(link.raw))if(text)anchor(text);
        }
        if(link.type==='heading'&&link!==token)anchor(plain(link.tokens??[]));
        // A footnote reads like a link definition.
        if(link.type!=='link'||link.raw.startsWith('[^'))return;
        const index=token.raw.indexOf(link.raw,at);
        const line=index<0?'':token.raw.slice(token.raw.lastIndexOf('\n',index-1)+1,index);
        const follows=end>=0&&index>=end&&/^[ \t]*(?:,|;|&|and|,[ \t]*and)[ \t]*$/.test(token.raw.slice(end,index));
        carried=follows?carried:LABEL.exec(line)?.[1]??(/^\s*(?:[-*+]|\d+[.)])\s+$/.test(line)?lead:'');
        if(index>=0)at=end=index+link.raw.length;
        const label=carried.trim().toLowerCase().replaceAll(' ','-');
        const kind=label==='area'?'area':labels.has(label)?label:'references';
        pending.push({from,path,kind,href:link.href,text:plain(link.tokens??[]).trim()});
      });
    }
  }
  if(rules.moduleError)report(project,rules.moduleError);
  const names=new Map<string,string>();
  for(const rule of rules.invariants){
    const path=rule.source??'ARCHITECTURE.md',id=rule.id??'Invariant '+rule.index;
    if(!rule.id)report(id,'ARCHITECTURE.md accepts links only. Move '+id+' to docs/invariants/.');
    const owner=nodes.get('doc:'+path)?.owner??project;
    add(id,'Invariant',id,owner,path,rule.rule,rule.scope);
    if(/\scheck:\s/.test(rule.rule))nodes.get(id)!.verification='named';
    else if(/\sreview:\s+(?!none\b)/.test(rule.rule))nodes.get(id)!.verification='review';
    names.set(rule.id??'Rule '+rule.index,id);
  }
  const assigned=new Map<string,string>();
  function assign(id:string,owner:string){
    const node=nodes.get(id);
    if(!node||node.type==='Project')return;
    if(assigned.has(id)&&assigned.get(id)!==owner)report(id,'Conflicting owners for '+id);
    else {node.owner=owner;assigned.set(id,owner);}
  }
  for(const {from,href,kind:label,path,text} of pending){
    if(!nodes.has(from)||/^(?:[a-z][\w+.-]*:|\/\/)/i.test(href))continue;
    let file:string,fragment:string;
    const hash=href.indexOf('#');
    try{
      file=decodeURIComponent((hash<0?href:href.slice(0,hash)).split('?')[0]!);
      fragment=hash<0?'':decodeURIComponent(href.slice(hash+1));
    }catch{report(from,'Invalid link '+href);continue;}
    const target=file?posix.normalize(file.startsWith('/')?file.slice(1):posix.join(posix.dirname(path),file)).replace(/\/$/,''):path;
    if(target==='..'||target.startsWith('../')||[...opaque].some(entry=>target===entry||target.startsWith(entry+'/')))continue;
    const named=fragment?target+'#'+fragment.toLowerCase():target;
    // The top of a page, its lines and a text search are places a browser finds without an anchor.
    const key=/^(?:top$|readme$|l\d+(?:c\d+)?(?:-l?\d+(?:c\d+)?)?$|:~:)/i.test(fragment)&&!targets.has(named)?target:named;
    const to=targets.get(key);
    if(!to||!nodes.has(to)){
      if(target!=='.'&&(!paths.has(target)||targets.has(target)))report(from,'Broken link '+href+' in '+path);
      continue;
    }
    const source=nodes.get(from)!,dest=nodes.get(to)!;
    const valid=(kind:string)=>relationships.some(r=>r.kind===kind&&r.from.some(t=>t===source.type)&&r.to.some(t=>t===dest.type));
    // A label is a relationship only between classified items. In a README or a guide it is ordinary writing.
    const loose=[source,dest].some(n=>n.type==='Document')||['Project','Instruction','Procedure'].includes(source.type)&&!valid(label);
    const kind=label!=='area'&&loose?'references':label;
    if(path==='ARCHITECTURE.md'&&dest.type==='Invariant'&&text!==dest.id)report(from,'Link to '+dest.id+' by ID only.');
    if(kind==='area'&&dest.type==='Area'){assign(from,to);continue;}
    if(kind!=='references'&&!valid(kind)){
      report(from,'Invalid '+kind+' relationship to '+to);continue;
    }
    if(kind==='owns'||kind==='contains'){assign(to,from);continue;}
    if(kind==='supersedes')dest.historical=true;
    if(from!==to||kind!=='references')edges.push({from,to,kind});
  }
  const config=files.get('crucible.json');
  if(config){
    try{
      const data=JSON.parse(config);
      for(const check of Array.isArray(data?.checks)?data.checks:[]){
        if(typeof check?.name!=='string')continue;
        const name:string=check.name;
        const id=add('check:'+name,'Check',name,project,'crucible.json');
        if(check.kind==='property')nodes.get(id)!.property=true;
        const target=names.get(name.split(' ')[0]!)??names.get(name.split(' ').slice(0,2).join(' '))??names.get(name.replace(/^Invariant /,'Rule ').split(' ').slice(0,2).join(' '));
        if(target)edges.push({from:id,to:target,kind:'tests'});
        if(check.kind==='lean'&&typeof check.proof==='string'){
          const proof=add('proof:'+name,'Proof',name,project,check.proof);
          if(target)edges.push({from:proof,to:target,kind:'formalizes'});
        }
      }
    }catch(error){report(project,'Cannot read check names from crucible.json: '+(error as Error).message,'warn');}
  }
  for(const node of nodes.values()){
    const {id,type,owner}=node;
    if(owner)edges.push({from:owner,to:id,kind:type==='Area'?'contains':'owns'});
    if(type==='Instruction'||type==='Procedure'){
      const kind=type==='Instruction'?'applies-to':'operates-on';
      if(!edges.some(e=>e.from===id&&e.kind===kind))edges.push({from:id,to:owner,kind});
    }
    if(type==='Proof'&&!edges.some(e=>e.from===id&&e.kind==='formalizes'))report(id,'Missing invariant link.','warn');
    if(type==='Invariant'&&!node.verification&&!edges.some(e=>e.to===id&&e.kind==='tests'))report(id,'No check linked.','warn');
  }
  const linked=new Set<string>(),cited=new Set<string>();
  for(const {from,to,kind} of edges){
    const source=nodes.get(from)!,dest=nodes.get(to)!;
    if(kind==='owns'||kind==='contains')continue;
    if(source.path!==dest.path)linked.add(dest.path);
    // A decision may name the one before it, and an index lists them all.
    if(kind!=='supersedes'&&dest.historical&&!source.historical&&!source.path.startsWith('docs/adr/')&&!cited.has(from+to)){
      cited.add(from+to);
      report(from,'Cites '+to+', which a later decision supersedes.','review');
    }
  }
  const typed=new Set([...nodes.values()].filter(n=>n.type!=='Document').map(n=>n.path));
  for(const {id,type,path,text} of nodes.values()){
    if(type==='Instruction'){
      const count=text.split(/\s+/).filter(Boolean).length;
      if(count>INSTRUCTION_WORDS)report(id,count+' words of agent instructions. Every agent reads them on every ticket.','warn');
    }
    // Readers find root files, folder indexes and files of a known type by their place.
    if(type==='Document'&&path.includes('/')&&!typed.has(path)&&!/(?:^|\/)(?:README|GLOSSARY)\.md$/i.test(path)&&!linked.has(path))
      report(id,'No other document links here.','warn');
  }
  for(const kind of ['contains','supersedes']){
    const links=new Map<string,string[]>(),seen=new Set<string>(),active=new Set<string>();
    for(const e of edges)if(e.kind===kind)links.set(e.from,[...links.get(e.from)??[],e.to]);
    function visit(id:string){
      if(active.has(id))report(id,'Cycle in '+kind);
      if(seen.has(id))return;
      seen.add(id);active.add(id);
      for(const next of links.get(id)??[])visit(next);
      active.delete(id);
    }
    for(const id of links.keys())visit(id);
  }
  const docs=[...files].filter(([path])=>!path.startsWith('docs/invariants/')&&!HISTORY.test(path)&&path.endsWith('.md')&&
    !nodes.get(targets.get(path)??'')?.historical).map(([path,text])=>({path,text}));
  for(const copy of invariantCopies(rules.invariants.filter(r=>r.id),docs,true)){
    const exact=copy.passage!==undefined&&normal(copy.passage).includes(normal(copy.text));
    const excerpt=(text:string)=>text.length>360?text.slice(0,359)+'…':text;
    findings.push({id:copy.name,message:'Repeated rule from '+copy.source+' at '+copy.where,level:exact?'block':'review',
      ...(copy.passage?{comparison:{rule:excerpt(copy.text),passage:excerpt(copy.passage)}}:{})});
  }
  const unique=new Map(edges.map(edge=>[JSON.stringify(edge),edge]));
  return {commit,nodes:[...nodes.values()],edges:[...unique.values()],findings};
}

/** Count repeated findings separately so a second copy cannot hide behind an old one. */
export function newFindings(candidate:Graph,base:Graph){
  const counts=new Map<string,number>();
  const key=(f:Finding)=>JSON.stringify([f.id,f.level,f.message.replace(/\.md:\d+$/,'.md').replace(/^\d+ words/,'words')]);
  for(const f of base.findings)counts.set(key(f),(counts.get(key(f))??0)+1);
  return candidate.findings.filter(f=>{
    const count=counts.get(key(f))??0;
    if(!count)return true;
    counts.set(key(f),count-1);
    return false;
  });
}
