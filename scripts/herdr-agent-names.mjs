// Apply the requested names-first Agents view through Herdr's personal clones.
// Shipped files and the person's original layout stay intact.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {setTimeout} from 'node:timers/promises';

const root=join(homedir(),'.config/herdr-app'),app=process.env.HERDR_APP_PATH??join(process.env.LOCALAPPDATA,'Programs/herdr-app/herdr-app.exe');
const run=promisify(execFile),command=async(name,args)=>{
  const result=JSON.parse((await run(app,['do',name,JSON.stringify(args)],{windowsHide:true,timeout:15000})).stdout);
  if(result.error)throw Error(result.error);return result;
};
// App commands acknowledge queued work before the clone is necessarily on disk.
async function cloned(kind,name,as){
  const path=kind==='mod'?join(root,'mods',as,'main.js'):join(root,'layouts',as+'.json');
  if(!existsSync(path)){
    await command(kind+'.clone',{name,as});
    const deadline=Date.now()+15000;
    while(!existsSync(path)&&Date.now()<deadline)await setTimeout(50);
    if(!existsSync(path))throw Error('Herdr did not create '+path);
  }
  return path;
}
const active=JSON.parse(readFileSync(join(root,'shared.json'),'utf8')).layout??'main';
const mod='factory-agents',layout=active.endsWith('-factory')?active:active+'-factory';
const file=await cloned('mod','agents',mod);let source=readFileSync(file,'utf8');
if(!source.includes('// Factory: show agent names before repository names.')){
  const before='const name = full ? a.space_name || label(a) : more ?? (/^\\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));';
  if(!source.includes(before))throw Error('The installed Agents layout changed; preserve it and inspect its row rendering.');
  source=source.replace('const more = detail.get(a.address);','const more = fullSpace(a);');
  source=source.replace('const row = (a, i, subs = []) => {','const fullSpace = (a) => (byPriority || a.pinned) ? a.space_name : null;\n    const row = (a, i, subs = []) => {');
  source=source.replace(before,'// Factory: show agent names before repository names.\n      const name = label(a) || a.program?.name || a.address;');
  source=source.replace('max_w(full && more ? 120 : 200)','max_w(full && more ? 200 : 260)');
  writeFileSync(file,source);
}
if(!source.includes('// Factory: identify each split pane independently.')){
  source=source.replace('const label = (a) => {',`const label = (a) => {
      // Factory: identify each split pane independently.
      if (a.app === "Orchestrator") return "Orchestrator";
      if (["Developer", "Verifier"].includes(a.app)) {
        const job = terminals().find(t => t.address === a.address)?.labels?.["factory-view"]?.split("|").at(-1);
        return a.app + (job ? " · " + job.slice(0, 8) : "");
      }`);
  writeFileSync(file,source);
}
const replacements={agents:mod};
if(!source.includes('// Factory: show the current assignment and its full hover text.')){
  const old='const job = terminals().find(t => t.address === a.address)?.labels?.["factory-view"]?.split("|").at(-1);';
  if(!source.includes(old))throw Error('The personal Agents layout changed; inspect its factory labels before updating.');
  source=source.replace(old,`// Factory: show the current assignment and its full hover text.
        const terminal = all.find(t => t.address === a.address);
        if (terminal?.report?.title) return terminal.report.title;
        const job = terminal?.labels?.["factory-view"]?.split("|").at(-1);`);
  source=source.replace('.id(`ag-${a.address}`)', '.id(`ag-${a.address}`).tooltip(all.find(t => t.address === a.address)?.report?.msg || label(a))');
  // Both the collapsed and expanded rows need the assignment on hover.
  source=source.replace('.id(`ag-${a.address}`)\n', '.id(`ag-${a.address}`).tooltip(all.find(t => t.address === a.address)?.report?.msg || label(a))\n');
  writeFileSync(file,source);
}
if(process.argv.includes('--reduced-motion')){
  for(const [original,copy] of [['agents',mod],['tabs','factory-tabs'],['pane','factory-pane']]){
    const path=await cloned('mod',original,copy),code=readFileSync(path,'utf8');
    writeFileSync(path,code.replaceAll('.spin(900)',''));
    await run(app,['check',join(root,'mods',copy)],{windowsHide:true,timeout:15000});
    replacements[original]=copy;
  }
}
const path=await cloned('layout',active,layout),tree=JSON.parse(readFileSync(path,'utf8'));
function replace(node){
  if(node?.mod&&replacements[node.mod])node.mod=replacements[node.mod];
  for(const value of Object.values(node??{}))if(value&&typeof value==='object')replace(value);
}
replace(tree);writeFileSync(path,JSON.stringify(tree,null,2)+'\n');await command('layout.switch',{name:layout});
await run(app,['check',join(root,'mods',mod)],{windowsHide:true,timeout:15000});
console.log('Agent names appear first in '+layout+'. Original layout: '+active+'.');
