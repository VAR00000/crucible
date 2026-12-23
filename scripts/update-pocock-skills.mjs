// Re-pin the bundled Matt Pocock skills to an upstream release (default: the latest release),
// the single update step for the skill freshness notice.
// Usage: npm run update:skills [-- <tag-or-commit>] [--root <factory-checkout>]
// The pin can be newer than the latest release; then only a named commit moves it (`-- main` for the newest).
// Review the resulting diff under skills/third-party/matt-pocock, and compare the repository-owned adaptations
// in skills/worker (implement, tdd, code-review) with their changed upstream originals, before committing.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {latestReleaseVersion} from '../src/project/github-release.ts';
import {pocockSkillsDirectory} from '../src/contracts/engineering-skills.ts';

const args=process.argv.slice(2),rootFlag=args.indexOf('--root');
const root=rootFlag>=0?args.splice(rootFlag,2)[1]:fileURLToPath(new URL('..',import.meta.url));
const repository='https://github.com/mattpocock/skills';
const vendor=join(root,pocockSkillsDirectory),manifestPath=join(vendor,'bundle.json');
const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024,windowsHide:true});
const blobId=text=>{const bytes=Buffer.from(text.replaceAll('\r\n','\n'));return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');};

const includes=(commit,older)=>{try{git('-C',clone,'merge-base','--is-ancestor',older,commit);return true;}catch(error){if(error.status===1)return false;throw error;}};

const ref=args[0]??`v${await latestReleaseVersion(`${repository}/releases`)}`;
const clone=mkdtempSync(join(tmpdir(),'herdr-pocock-'));
try{
 git('clone','--quiet','--filter=blob:none','--no-checkout',repository,clone);
 const commit=git('-C',clone,'rev-parse',`${ref}^{commit}`).trim();
 if(commit===manifest.revision)console.log(`Already pinned to ${ref} (${commit}).`);
 else if(!args[0]&&includes(manifest.revision,commit))console.log(`The pin ${manifest.revision} already includes the latest release ${ref}. Name a commit to move it, for example: npm run update:skills -- main`);
 else{
 const tree=git('-C',clone,'ls-tree','-r',commit).split('\n').filter(Boolean).map(line=>{
  const [meta,path]=line.split('\t');const [,type,sha]=meta.split(' ');return {type,sha,path};
 });
 const prefix=`${manifest.upstream.root}/`,depth=manifest.upstream.catalogDepth;
 const skills={};
 for(const name of Object.keys(manifest.skills)){
  const marker=tree.find(entry=>entry.type==='blob'&&entry.path.startsWith(prefix)&&entry.path.endsWith(`/${name}/SKILL.md`)
   &&entry.path.slice(prefix.length).split('/').length===depth+1);
  if(!marker)throw Error(`Upstream ${ref} no longer has the selected skill ${name}; decide on a replacement before re-pinning`);
  const directory=dirname(marker.path)+'/',target=join(vendor,name);
  rmSync(target,{recursive:true,force:true});
  skills[name]=[];
  for(const entry of tree.filter(item=>item.type==='blob'&&item.path.startsWith(directory))){
   const relative=entry.path.slice(directory.length),file=join(target,...relative.split('/'));
   mkdirSync(dirname(file),{recursive:true});
   writeFileSync(file,execFileSync('git',['-C',clone,'cat-file','blob',entry.sha],{maxBuffer:64*1024*1024,windowsHide:true}));
   skills[name].push({path:relative,blob:entry.sha});
  }
 }
 const license=tree.find(entry=>entry.path==='LICENSE');if(!license)throw Error(`Upstream ${ref} has no LICENSE`);
 writeFileSync(join(vendor,'LICENSE'),execFileSync('git',['-C',clone,'cat-file','blob',license.sha],{windowsHide:true}));
 const readmePath=join(vendor,'README.md'),readme=readFileSync(readmePath,'utf8').replaceAll(manifest.revision,commit);
 writeFileSync(readmePath,readme);
 writeFileSync(manifestPath,JSON.stringify({...manifest,revision:commit,license:license.sha,readme:blobId(readme),skills},null,2)+'\n');
 console.log(`Pinned the Matt Pocock skills to ${ref} (${commit}). Review git diff skills/third-party/matt-pocock skills/worker before committing.`);
 }
}finally{rmSync(clone,{recursive:true,force:true});}
