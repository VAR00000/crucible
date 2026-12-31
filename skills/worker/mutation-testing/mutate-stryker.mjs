// Mutation testing with StrykerJS or Stryker.NET on the lines this change added or edited. Needs changed-lines.mjs beside it.
import {existsSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {fail,printSurvivors,run,short} from './changed-lines.mjs';

// Set these four for the project: which files hold product code, where the tool writes its JSON report, and how it runs on some files.
// These are for JavaScript and TypeScript; languages.md in the mutation-testing skill has those for C#.
const isSource=path=>/^src\/.*\.[cm]?[jt]sx?$/.test(path)&&!/\.(?:test|spec|d)\./.test(path);
const report='reports/mutation/mutation.json';
const listsEveryFile=false; // whether the report also names files without planted bugs
const command=(files,lines)=>[process.execPath,'node_modules/@stryker-mutator/core/bin/stryker.js','run','--reporters','json',
  // Stryker reads these as patterns: a name with special characters is matched whole, without line numbers.
  '--mutate',files.flatMap(file=>/[^\p{L}\p{N}_./ -]/u.test(file)?file.replace(/[^\p{L}\p{N}_./ -]/gu,'?'):lines.get(file).map(([from,to])=>`${file}:${from}-${to}`)).join(',')];

// One spelling per file: Windows also has short names, and drive letters in either case.
const real=path=>existsSync(path)?realpathSync.native(path):resolve(path);

printSurvivors({isSource,plant(lines){
  rmSync(report,{force:true}); // never read the report of an earlier run
  run(command([...lines.keys()],lines));
  const reported=new Map(Object.entries(JSON.parse(readFileSync(report,'utf8')).files).map(([name,result])=>[real(name),result])),bugs=[];
  for(const file of lines.keys()){
    const result=reported.get(real(file)),leftOut=()=>fail(`Stryker left out ${file}, which this change edits. Correct the pattern or the projects it runs on.`);
    if(!result){
      if(listsEveryFile)leftOut();
      console.error(`Stryker planted nothing in ${file}.`);
      continue;
    }
    const {source,mutants}=result,text=source.split('\n');
    if(!mutants.length&&/ignored by mutate filter/i.test(source))leftOut();
    for(const {status,statusReason,location:{start,end},mutatorName,replacement} of mutants){
      if(/mutate filter/.test(statusReason)&&lines.get(file).some(([from,to])=>start.line>=from&&end.line<=to))leftOut();
      if(status==='CompileError')continue; // the compiler finds this one, so no test has to
      const original=text.slice(start.line-1,end.line).map((line,index,all)=>line.slice(index?0:start.column-1,index===all.length-1?end.column-1:undefined)).join(' ');
      bugs.push({file,from:start.line,to:end.line,what:`${mutatorName}: ${short(original)} became ${short(replacement)}`,
        missed:{Survived:'all tests passed',NoCoverage:'no test runs this line'}[status]});
    }
  }
  return bugs;
}});
