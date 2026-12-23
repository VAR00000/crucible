import {copyFileSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildFixtureWindowsJob,copyWindowsJobImports} from './windows-job-fixture.ts';

export function buildScopedVerificationJob(input:string,root:string,scope:string){
 // The Linux helper in root/src reads its private slot names from root/.verification-scope.
 const source=readFileSync(input,'utf8');
 const scripts=join(root,'scripts');
 mkdirSync(scripts,{recursive:true});
 if(process.platform==='linux'){
  // The verification policy hash still reads scripts/windows-job.cs from the runtime.
  writeFileSync(join(scripts,'windows-job.cs'),source);
  writeFileSync(join(root,'.verification-scope'),scope);
  return;
 }
 writeFileSync(join(scripts,'windows-job.cs'),source.replace(/herdr-factory-(?:bridged-)?verification(?:-gate)?-v1/g,name=>`${name}-${scope}`));
 buildFixtureWindowsJob(root);
}

/** Use the native helper with private job and mutex names in this contained file and its descendants. */
export function verificationSlotPreload(root:string,temporary:string,scope:string):string{
 const fixture=join(temporary,'verification'),src=join(fixture,'src','platform');
 mkdirSync(src,{recursive:true});
 if(process.platform==='linux'){
  // Descendants inherit the scope; the Linux helper appends it to every slot name.
  const preload=join(fixture,'verification-scope.mjs');
  writeFileSync(preload,`process.env.CRUCIBLE_VERIFICATION_SCOPE=${JSON.stringify(scope)};
import {tmpdir} from 'node:os';
import {isAbsolute,relative} from 'node:path';
const temporary=${JSON.stringify(temporary)};
const inside=path=>{
 if(!path||!isAbsolute(path))return false;
 const child=relative(temporary,path);
 return child!=='..'&&!child.startsWith('../')&&!isAbsolute(child);
};
if((inside(process.argv[1])||inside(process.cwd()))&&!inside(tmpdir()))
 process.env.TEMP=process.env.TMP=process.env.TMPDIR=temporary;
`);
  return `--import=${pathToFileURL(preload).href}`;
 }
 const original=join(root,'src','platform','windows-job.ts'),scoped=join(src,'windows-job.ts');
 copyFileSync(original,scoped);
 copyWindowsJobImports(src);
 buildScopedVerificationJob(join(root,'scripts','windows-job.cs'),fixture,scope);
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
const compiled=${JSON.stringify(pathToFileURL(join(root,'dist','src','platform','windows-job.js')).href)};
const scoped=${JSON.stringify(pathToFileURL(scoped).href)};
registerHooks({resolve(specifier,context,nextResolve){
 const target=nextResolve(specifier,context);
 const href=target.url.toLowerCase();
 return href===original.toLowerCase()||href===compiled.toLowerCase()?nextResolve(scoped,context):target;
}});
`);
 return `--import=${pathToFileURL(preload).href}`;
}
