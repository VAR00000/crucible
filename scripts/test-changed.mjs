import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {join,posix,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const suiteTest=/^(?:test\/[^/]+\.test\.ts|(?:experiments\/temporal\/test|deploy\/temporal)\/[^/]+\.test\.mjs)$/;
const workflowChange=/^(?:experiments\/temporal\/(?!test\/)|deploy\/temporal\/(?!.*\.test\.))/;
const workflowTests=/^experiments\/temporal\/test\/(?:[^/]*replay|invocation|recovery-persistence|orchestrator-triage-preparation)\.test\.mjs$/;
const sharedInputs=/^(?:package(-lock)?\.json|(?:.*\/)?tsconfig[^/]*\.json|test\/.*\.py|[^/]*\.py)$/;
const prose=/^(?:docs\/|roles\/)|\.md$/;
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
  if(/^tools\/dashboard\//.test(path)||/^src\/dashboard[^/]*\.ts$/.test(path)){
   for(const test of tests.filter(test=>/^test\/dashboard(?:-browser(?:-[^/]+)?)?\.test\.ts$/.test(test)))
    add(test,`dashboard coverage for ${path}`);
  }else if(/^test\/(?:run-tests|full-suite|suite-worker)\.ts$/.test(path)){
   add('test/test-scratch.test.ts',`contained harness coverage for ${path}`);
   add('test/harness-guard.test.ts',`harness guard coverage for ${path}`);
  }
  if(workflowChange.test(path)){
   for(const test of tests.filter(test=>workflowTests.test(test)))add(test,`workflow and replay coverage for ${path}`);
  }
  if(!affected&&!prose.test(path))unmapped.push(path);
 }
 return {selected,unmapped};
}

function main(args){
 const dryRun=args[0]==='--dry-run';
 if(dryRun)args=args.slice(1);
 const explicit=args[0]==='--';
 if(args.length&&!explicit)throw Error('Usage: npm run test:changed -- [--dry-run] [-- path ...]');
 const tracked=git('ls-files','--cached','--others','--exclude-standard','-z');
 const changed=explicit?args.slice(1).map(path=>path.replaceAll('\\','/')):[
  ...git('diff','--no-renames','--name-only','-z','main...HEAD'),
  ...git('diff','--no-renames','--name-only','-z','HEAD'),
  ...git('ls-files','--others','--exclude-standard','-z'),
 ];
 const paths=[...new Set(tracked)].filter(path=>existsSync(join(root,path)));
 const {selected,unmapped}=selectTests(paths,path=>readFileSync(join(root,path),'utf8'),changed);
 if(unmapped.length){
  console.log(`Complete suite selected for shared or unmapped inputs: ${unmapped.join(', ')}`);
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
