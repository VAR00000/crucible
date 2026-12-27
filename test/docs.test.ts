import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {join,posix} from 'node:path';
import {test} from 'node:test';

// The documents about using Crucible stay apart from those about developing it, which the public copy leaves out, and every link
// leads somewhere ("Which document a text belongs in" in the development docs).
const root=join(import.meta.dirname,'..');
const read=(path:string)=>readFileSync(join(root,path),'utf8').replaceAll('\r\n','\n');
const listed=(...options:string[])=>execFileSync('git',['ls-files','-z',...options],{cwd:root,encoding:'utf8',maxBuffer:1<<26}).split('\0').filter(path=>path&&existsSync(join(root,path)));
const present=new Set(listed('--cached','--others','--exclude-standard').flatMap(path=>{
  const paths=[path];
  for(let folder=posix.dirname(path);folder!=='.';folder=posix.dirname(folder))paths.push(folder);
  return paths;
}));
/** Hand-written documents. Third-party skills keep their upstream text, and fixtures stand for other projects. */
const documents=listed().filter(path=>path.endsWith('.md')&&!/^(?:skills\/third-party|test\/fixtures|docs\/changes|scripts|docs\/history|prompts)\/|^CHANGELOG\.md$/.test(path)).sort();

const blank=(text:string)=>text.replace(/[^\n]/g,' ');
/** The text without comments and fenced code, with every line kept so that line numbers hold. */
const withoutFences=(text:string)=>text.replace(/<!--[\s\S]*?-->/g,blank).replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[^\n]*$/gm,blank);
const line=(text:string,index:number)=>text.slice(0,index).split('\n').length;

/** The anchors GitHub gives a document's headings, and those the document sets itself. */
function anchors(path:string):Set<string>{
  const text=withoutFences(read(path)),found=new Set([...text.matchAll(/<a (?:id|name)="([^"]+)"/g)].map(match=>match[1]!)),seen=new Map<string,number>();
  for(const [,heading] of text.matchAll(/^#{1,6} +(.+?) *#*$/gm)){
    const slug=heading!.replace(/!?\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/<[^>]+>/g,'').toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu,'').replaceAll(' ','-'),again=seen.get(slug)??0;
    seen.set(slug,again+1);
    found.add(again?`${slug}-${again}`:slug);
  }
  return found;
}

/** Each relative link and picture with the repository path it leads to. */
function links(path:string):{line:number;link:string;target:string;anchor:string|undefined}[]{
  const plain=withoutFences(read(path)).replace(/`[^`\n]*`/g,blank);
  return [...plain.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|\b(?:href|src|srcset)="([^"\s]+)"|^\[[^\]\n]+\]:[ \t]*(\S+)/gm)].flatMap(match=>{
    const link=(match[1]??match[2]??match[3])!;
    if(/^[a-z][a-z\d+.-]*:|^\/\//i.test(link))return [];
    const [file,anchor]=link.split('#',2) as [string,string?];
    const target=file?posix.normalize(posix.join(posix.dirname(path),decodeURIComponent(file))).replace(/\/$/,''):path;
    return [{line:line(plain,match.index),link,target,anchor}];
  });
}

test('every link in the documentation leads to a file and a heading that exist',()=>{
  const cache=new Map<string,Set<string>>(),broken:string[]=[];
  let checked=0;
  for(const path of documents)for(const {line,link,target,anchor} of links(path)){
    checked++;
    if(target!=='.'&&!present.has(target)){broken.push(`${path}:${line} ${link}: no such file`);continue;}
    if(!anchor||!target.endsWith('.md'))continue;
    if(!cache.has(target))cache.set(target,anchors(target));
    if(!cache.get(target)!.has(anchor.toLowerCase()))broken.push(`${path}:${line} ${link}: no such heading`);
  }
  assert.ok(checked>200,`the documents have links (${checked} found)`);
  assert.deepEqual(broken,[]);
});

/** What an owner reads: the README, the user documents and the skills an installation copies into agents. */
const ownerDocuments=documents.filter(path=>path==='README.md'||/^docs\/(?:(?:skill-workflow|test-runs)\/)?[^/]+$|^skills\/superagent\//.test(path));

test('the documents about using Crucible do not lead into the ones about developing it',()=>{
  assert.ok(ownerDocuments.length>25,`${ownerDocuments.length} user documents found`);
  const leads=ownerDocuments.flatMap(path=>links(path).filter(({target})=>/^(?:AGENTS|REVIEW)\.md$|^test\//.test(target)).map(({line,link})=>`${path}:${line} ${link}`));
  assert.deepEqual(leads,[],'move the text to the development docs, or say what it means for the owner');
});

test('the documents about using Crucible say nothing about its own tests, releases or tickets',()=>{
  // Only what can never mean the reader's own project. `npm run build` and scripts/crucible.mjs are part of a manual installation,
  // and #12, #123 or #1234 stand for any ticket in an example. A colour in a chart follows a colon.
  const scripts=Object.keys((JSON.parse(read('package.json')) as {scripts:Record<string,string>}).scripts).filter(name=>/:|^(?:publish-public|activate|public-scan)$/.test(name));
  const own:[RegExp,string,(match:string)=>boolean][]=[
    [/\bnpm run [\w:-]+/g,'a development command',match=>scripts.includes(match.slice('npm run '.length))],
    [/\b(?:test|scripts)\/[\w./-]*\w/g,'part of Crucible\'s source',match=>present.has(match)&&match!=='scripts/crucible.mjs'],
    [/\bday[- ]in[- ]the[- ]life\b|\bportal walk\b|\bheavy-test lock\b/gi,'one of Crucible\'s own tests',()=>true],
    [/(?<![\w/&#:-])#\d{3,4}\b/g,'an issue number of Crucible',match=>!/^#1234?$/.test(match)],
  ];
  const found=ownerDocuments.flatMap(path=>{
    const text=read(path).replace(/<!--[\s\S]*?-->/g,blank);
    return own.flatMap(([pattern,what,isOwn])=>[...text.matchAll(pattern)].filter(match=>isOwn(match[0])).map(match=>`${path}:${line(text,match.index)} "${match[0]}" is ${what}`));
  });
  assert.deepEqual(found,[],'move the text to the development docs (see "Which document a text belongs in" there)');
});
