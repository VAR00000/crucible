import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

export function writeScopedVerificationSource(input:string,output:string,scope:string){
 const source=readFileSync(input,'utf8');
 writeFileSync(output,source.replace(/herdr-factory-(?:bridged-)?verification(?:-gate)?-v1/g,name=>`${name}-${scope}`));
}

/** Use the native helper with private job and mutex names in this contained file and its descendants. */
export function verificationSlotPreload(root:string,temporary:string,scope:string):string{
 const fixture=join(temporary,'verification'),src=join(fixture,'src'),scripts=join(fixture,'scripts');
 mkdirSync(src,{recursive:true});mkdirSync(scripts);
 const original=join(root,'src','windows-job.ts'),scoped=join(src,'windows-job.ts');
 copyFileSync(original,scoped);
 writeScopedVerificationSource(join(root,'scripts','windows-job.cs'),join(scripts,'windows-job.cs'),scope);
 const preload=join(fixture,'verification-scope.mjs');
 writeFileSync(preload,`import {registerHooks} from 'node:module';
import {tmpdir} from 'node:os';
import {isAbsolute,relative} from 'node:path';
const temporary=${JSON.stringify(temporary)};
const inside=path=>{
 if(!path||!isAbsolute(path))return false;
 const child=relative(temporary,path);
 return child!=='..'&&!child.startsWith('..\\\\')&&!isAbsolute(child);
};
// Core can supply its service TEMP. Normalize both fixture launches and checks
// of those launches' environment, which run as Node snippets in the worktree.
if((inside(process.argv[1])||inside(process.cwd()))&&!inside(tmpdir()))
 process.env.TEMP=process.env.TMP=process.env.TMPDIR=temporary;
const original=${JSON.stringify(pathToFileURL(original).href)};
const compiled=${JSON.stringify(pathToFileURL(join(root,'dist','src','windows-job.js')).href)};
const scoped=${JSON.stringify(pathToFileURL(scoped).href)};
registerHooks({resolve(specifier,context,nextResolve){
 const target=nextResolve(specifier,context);
 const href=target.url.toLowerCase();
 return href===original.toLowerCase()||href===compiled.toLowerCase()?nextResolve(scoped,context):target;
}});
`);
 return `--import=${pathToFileURL(preload).href}`;
}
