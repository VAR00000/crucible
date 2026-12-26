import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {join,posix,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const suiteTest=/^test\/(?:[^/]+\.test\.ts|temporal\/(?:deploy\/)?[^/]+\.test\.mjs)$/;
const workflowChange=/^(?:src|deploy)\/temporal\//;
const workflowTests=/^test\/temporal\/(?:[^/]*replay|invocation|recovery-persistence|orchestrator-triage-preparation)\.test\.mjs$/;
const sharedInputs=/^(?:package(-lock)?\.json|(?:.*\/)?tsconfig[^/]*\.json|test\/.*\.py|[^/]*\.py)$/;
const prose=/^(?:docs\/|prompts\/roles\/)|\.md$/;
const code=/\.(?:[cm]?[jt]sx?|html)$/;
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);

// Match literal imports, re-exports, import()/new URL(), and paths to executable or data fixtures.
// Match only actual repository paths. A deleted path stays in the graph for its remaining importers.
const literals=/(?:'([^'\r\n]+)'|"([^"\r\n]+)"|`([^`\r\n]+)`)/g;
const typeOnly=/^\s*(?:import|export)\s+type\b[^'";]*\bfrom\s*["'][^'"\r\n]+["']/gm;
export function selectTests(paths,contents,changed){
 const known=new Set([...paths,...changed]);
 const tests=paths.filter(path=>suiteTest.test(path)).sort(),testSet=new Set(tests);
 const importers=new Map();
 for(const path of paths.filter(path=>code.test(path))){
  for(const match of contents(path).replace(typeOnly,'').matchAll(literals)){
   const specifier=(match[1]??match[2]??match[3]).split(/[?#]/,1)[0];
   if(!specifier.includes('/'))continue;
   const local=posix.normalize(posix.join(posix.dirname(path),specifier));
   const candidates=specifier.startsWith('.')?[local]:[specifier,local];
   for(const candidate of candidates.flatMap(path=>[path,path.replace(/\.js$/,'.ts')])){
    if(!known.has(candidate)||candidate===path)continue;
    if(!importers.has(candidate))importers.set(candidate,new Set());
    importers.get(candidate).add(path);
   }
  }
 }
 const selected=new Map(),unmapped=[];
 for(const path of [...new Set(changed)].sort()){
  if(sharedInputs.test(path)){unmapped.push(path);continue;}
  let affected=false;
  const add=(test,why)=>{
   if(!testSet.has(test))return;
   if(!selected.has(test))selected.set(test,new Set());
   selected.get(test).add(why);
   affected=true;
  };
  const queue=new Set([path]);
  for(const current of queue){
   if(testSet.has(current))add(current,current===path?'changed test':`depends on ${path}`);
   for(const importer of importers.get(current)??[])queue.add(importer);
  }
  if(/^tools\/dashboard\//.test(path)||/^src\/(?:dashboard\/.*|dashboard[^/]*)\.ts$/.test(path)){
   for(const test of tests.filter(test=>/^test\/dashboard(?:-\d+|-browser(?:-[^/]+)?)?\.test\.ts$/.test(test)))
    add(test,`dashboard coverage for ${path}`);
  }else if(/^test\/(?:run-tests|full-suite|suite-worker)\.ts$/.test(path)){
   add('test/test-scratch.test.ts',`contained harness coverage for ${path}`);
   add('test/harness-guard.test.ts',`harness guard coverage for ${path}`);
  }
  if(workflowChange.test(path)){
   for(const test of tests.filter(test=>workflowTests.test(test)))add(test,`workflow and replay coverage for ${path}`);
  }
  if(/^scripts\/module-(?:map|exceptions)\.json$/.test(path))add('test/module-boundaries.test.ts',`module boundaries of ${path}`);
  if(!affected&&!prose.test(path))unmapped.push(path);
  // The boundary test reads every source file, so no import leads to it. Selected last: it covers no behavior.
  if(/^src\//.test(path))add('test/module-boundaries.test.ts',`module boundaries of ${path}`);
  // Likewise the test of the documents' links and of what each document is about.
  if(/\.md$/.test(path)&&!/^(?:docs\/changes|test\/fixtures)\//.test(path))add('test/docs.test.ts',`links and subject of ${path}`);
 }
 return {selected,unmapped};
}

function main(args){
 const dryRun=args[0]==='--dry-run';
 if(dryRun)args=args.slice(1);
 const explicit=args[0]==='--';
 if(args.length&&!explicit)throw Error('Usage: npm run test:changed -- [--dry-run] [-- path ...]');
 const candidate=git('rev-parse','HEAD')[0].trim();
 const base=explicit?candidate:git('merge-base','main',candidate)[0].trim();
 const local=explicit?[]:[
  ...git('diff','--no-renames','--name-only','-z',candidate),
  ...git('ls-files','--others','--exclude-standard','-z'),
 ];
 const tracked=git('ls-files','--cached','--others','--exclude-standard','-z');
 const changed=explicit?args.slice(1).map(path=>path.replaceAll('\\','/')):[
  ...git('diff','--no-renames','--name-only','-z',base,candidate),
  ...local,
 ];
 const paths=[...new Set(tracked)].filter(path=>existsSync(join(root,path)));
 const {selected,unmapped}=selectTests(paths,path=>readFileSync(join(root,path),'utf8'),changed);
 const scope=explicit?' (explicit paths, current worktree)':local.length?' (includes local changes)':'';
 console.log(`Affected tests for ${base}..${candidate}${scope}`);
 if(unmapped.length){
  console.log('Complete suite selected because some inputs require broader coverage.');
  for(const path of unmapped){
   console.log(`  ${JSON.stringify(path)} — ${sharedInputs.test(path)?'shared input':'no mapped tests'}`);
  }
  return dryRun?0:spawnSync(process.execPath,['test/run-tests.ts'],{cwd:root,stdio:'inherit'}).status??1;
 }
 const files=[...selected.keys()].sort();
 console.log(`${files.length} affected test files`);
 for(const file of files)console.log(`${file}  —  ${[...selected.get(file)].join(', ')}`);
 if(dryRun||!files.length)return 0;
 return spawnSync(process.execPath,['test/run-tests.ts','--affected','--',...files],{cwd:root,stdio:'inherit'}).status??1;
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 process.exitCode=main(process.argv.slice(2));
}
