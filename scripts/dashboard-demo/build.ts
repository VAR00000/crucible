#!/usr/bin/env node
// Builds the static demo of the dashboard, which .github/workflows/dashboard-demo.yml puts on GitHub Pages:
//   node scripts/dashboard-demo/build.ts <new directory>
// It is the page of tools/dashboard as it is, with the example data of the dashboard tests and the server's own usage arithmetic. The
// result works below any address, because every file is named relative to the page.
import {cpSync,existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {inputIncludesCache} from '../../src/checks/cost-budget.ts';
import {resolveUsageReport} from '../../src/checks/usage-report.ts';
import {demoState} from '../../test/dashboard-demo-fixture.ts';

const root=fileURLToPath(new URL('../../',import.meta.url)),page=join(root,'tools','dashboard');
/** Modules without I/O that also run in a browser. */
const shared=['src/dashboard/dashboard-usage.ts','src/dashboard/dashboard-usage-versions.ts','src/contracts/release-version.ts',
  'src/superagent/superagent-log-page.ts','test/usage-fixture.ts'];

function changed(text:string,from:RegExp,to:string,what:string){
  if(!text.match(from))throw Error(`The dashboard has no ${what} any more: correct scripts/dashboard-demo/build.ts.`);
  return text.replace(from,to);
}

export function buildDemo(out:string,takenAt=Date.now()){
  if(existsSync(out)&&readdirSync(out).length)throw Error(out+' is not empty.');
  mkdirSync(out,{recursive:true});
  const write=(name:string,text:string)=>writeFileSync(join(out,name),text);

  for(const file of readdirSync(page,{withFileTypes:true})){
    if(!file.isFile()||/\.d\.ts$|^index\.html$|^service-worker\.js$/.test(file.name))continue;
    const text=readFileSync(join(page,file.name),'utf8');
    write(file.name,file.name.endsWith('.js')?text.replace(/(from\s*['"])\//g,'$1./').replaceAll('location.pathname','demoPath()'):
      file.name.endsWith('.css')?text.replaceAll('url(/','url(./'):text.replace(/": "\/(?=")/g,'": "./').replaceAll('": "/','": "./'));
  }
  cpSync(join(page,'fonts'),join(out,'fonts'),{recursive:true});
  cpSync(join(page,'icons'),out,{recursive:true,filter:path=>!path.endsWith('.ts')});

  const note='<p id="demo-note" class="state">Demo with example data, which starts over from time to time. <a class="link" href="https://github.com/VAR00000/crucible" target="_blank" rel="noreferrer">Crucible on GitHub</a></p>';
  let html=readFileSync(join(page,'index.html'),'utf8').replace(/(href|src)="\/(?=")/g,'$1="./').replace(/(href|src)="\/(?!\/)/g,'$1="./');
  html=changed(html,/<title>Crucible<\/title>/,'<title>Crucible dashboard demo</title>\n  <meta name="description" content="The Crucible dashboard with example data.">','title');
  html=changed(html,/(?=<script type="module")/,'<script type="module" src="./demo.js"></script>\n  ','module script');
  html=changed(html,/(?=<\/head>)/,'  <style>@media (min-width:901px) { #demo-note { max-width:none; margin:0; padding:10px 24px 0 calc(var(--rail-width) + 32px); } }</style>\n','head');
  html=changed(html,/(?=<footer id="state")/,note+'\n  ','footer');
  for(const name of ['index','usage','projects','project','superagent','whats-new'])write(name+'.html',html);

  let knowledge=readFileSync(join(page,'knowledge.html'),'utf8').replace(/(href|src)="\/(?!\/)/g,'$1="./');
  knowledge=changed(knowledge,/<title>Knowledge · Crucible<\/title>/,'<title>Knowledge · Crucible dashboard demo</title>','knowledge title');
  knowledge=changed(knowledge,/(?=<script type="module")/,'<script type="module" src="./demo.js"></script>\n','knowledge script');
  knowledge=changed(knowledge,/(?=<\/main>)/,note+'\n','knowledge page');
  write('knowledge.html',knowledge);

  write('demo.js',readFileSync(join(root,'scripts','dashboard-demo','demo.js'),'utf8'));
  for(const file of shared)write(basename(file,'.ts')+'.js',stripTypeScriptTypes(readFileSync(join(root,file),'utf8'))
    .replace(/(from\s*')(?:\.{1,2}\/)+(?:[\w-]+\/)*([\w-]+)\.ts'/g,"$1./$2.js'"));
  // The rest of cost-budget.ts reads the ledger, so the browser gets only the function that the report needs.
  write('cost-budget.js','export const inputIncludesCache='+inputIncludesCache.toString()+';\n');
  const {version}=JSON.parse(readFileSync(join(root,'package.json'),'utf8')) as {version:string};
  const {view,projectDetails,knowledge:graphs,rows,teams}=demoState(takenAt),{log,...superagent}=view.superagent!;
  write('data.js',Object.entries({takenAt,zone:new Date(takenAt).getTimezoneOffset(),settings:resolveUsageReport(''),dashboard:{...view,superagent,versionLabel:'Crucible '+version},logPages:log,projectDetails,graphs,workRows:rows,teams})
    .map(([name,value])=>`export const ${name}=${JSON.stringify(value)};\n`).join(''));
}

if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  if(!process.argv[2])throw Error('Name a new directory: node scripts/dashboard-demo/build.ts <directory>');
  buildDemo(resolve(process.argv[2]));
}
