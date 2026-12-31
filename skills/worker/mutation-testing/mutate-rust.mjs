// Mutation testing with cargo-mutants on the lines this change added or edited. Needs changed-lines.mjs beside it.
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {changes,fail,printSurvivors,run} from './changed-lines.mjs';

// Set these three for the project: which files hold product code, the folder of the Cargo workspace, such as 'server/' ('' for the root),
// and the tool with any options, such as '--test-tool=nextest'.
const isSource=path=>/^src\/.*\.rs$/.test(path);
const workspace='';
const tool=['cargo','mutants','--cap-lints=true']; // else a bug that only causes a warning is not tried where warnings are errors

printSurvivors({isSource,plant(lines){
  const folder=mkdtempSync(join(tmpdir(),'mutation-')),patch=join(folder,'change.diff'),cargo=[...tool,'--dir',workspace||'.'];
  process.on('exit',()=>rmSync(folder,{recursive:true,force:true}));
  const seen=new Set(run([...cargo,'--list-files'],{output:true}).split(/\r?\n/).map(file=>workspace+file.replaceAll('\\','/')));
  for(const file of lines.keys())if(!seen.has(file))fail(`cargo-mutants does not see ${file}, which this change edits. Correct the workspace folder or .cargo/mutants.toml.`);
  writeFileSync(patch,changes('--relative='+workspace,'--',...lines.keys()));
  run([...cargo,'--in-diff',patch,'--output',folder,'--colors','never'],{accept:[0,2,3]}); // 2: some were missed, 3: some ran out of time
  const report=join(folder,'mutants.out','outcomes.json');
  if(!existsSync(report))return [];
  return JSON.parse(readFileSync(report,'utf8')).outcomes.flatMap(({scenario:{Mutant:bug},summary})=>{
    if(!bug||summary==='Unviable')return []; // the first entry is the run without a bug; an unviable one did not compile
    if(!['CaughtMutant','MissedMutant','Timeout'].includes(summary))fail(`cargo-mutants could not try ${bug.name}: ${summary}`);
    const {start,end}=bug.span;
    return [{file:workspace+bug.file.replaceAll('\\','/'),from:start.line,to:end.line,what:bug.name.replace(/^.*?:\d+:\d+: /,''),missed:summary==='MissedMutant'&&'all tests passed'}];
  });
}});
