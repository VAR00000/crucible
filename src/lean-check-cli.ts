import {deepStrictEqual} from 'node:assert';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,writeSync} from 'node:fs';
import {sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {leanCommand,type LeanSpec} from './checks/lean.ts';
import {environmentUnavailableMarker,ENVIRONMENT_UNAVAILABLE_EXIT} from './checks/check-resource-output.ts';
import {projectFileCandidates} from './project/project.ts';

function source(path:string){
  let current='';
  for(const part of path.split('/')){
    current=current?current+'/'+part:part;
    if(lstatSync(current).isSymbolicLink())throw Error('Protected input cannot be a symbolic link: '+path);
  }
  return readFileSync(path,'utf8').replaceAll('\r\n','\n');
}

const standard=new Set(['propext','Quot.sound','Classical.choice']);
function auditTheorems(names:string[],report:string){
  const lines=report.split('\n');
  if(lines.length!==names.length)throw Error('Unexpected Lean audit output: '+report);
  names.forEach((name,index)=>{
    const line=lines[index]!;
    if(line==="'"+name+"' does not depend on any axioms")return;
    const match=/^'([^']+)' depends on axioms: \[([^\]]+)\]$/.exec(line);
    if(match?.[1]!==name||!match[2]!.split(',').every(item=>standard.has(item.trim())))
      throw Error('Expected only standard Lean axioms for '+name+'. Lean reported '+line);
  });
}

// Keep project code in a child. Only a completed comparison produces the receipt on fd 3.
async function compare(path:string){
  const {verify}=await import(pathToFileURL(path).href);
  if(typeof verify!=='function')throw Error('Export verify(compare) from '+path);
  let count=0;
  let failed=false;
  await verify((actual:unknown,expected:unknown)=>{
    try{deepStrictEqual(actual,expected);count++;}
    catch(error){failed=true;throw error;}
  });
  if(failed||!count)throw Error('No successful comparison run in '+path);
  writeSync(3,String(count));
}

function verify(spec:LeanSpec){
  leanCommand(spec);
  const file=projectFileCandidates('.').find(path=>existsSync(path));
  if(!file)throw Error('Candidate removed the project configuration');
  const config=JSON.parse(source(file.split(sep).join('/')));
  if(!Array.isArray(config.checks)||!config.checks.some((entry:unknown)=>isDeepStrictEqual(entry,spec)))
    throw Error('Candidate removed or changed the captured Lean check');
  const inputs=[spec.proof,spec.conformance,'lean-toolchain'].map(source);
  const hash=createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
  if(hash!==spec.sha256)throw Error('Protected Lean inputs changed. Review the revision with the owner before updating the project baseline.');
  const version=/^leanprover\/lean4:v(\d+\.\d+\.\d+)$/.exec(inputs[2]!.trim())?.[1];
  if(!version)throw Error('Pin a release in lean-toolchain (leanprover/lean4:vX.Y.Z)');
  const options={encoding:'utf8',windowsHide:true} as const;
  const tool=spawnSync('lean',['--version'],options);
  if(tool.status!==0||!tool.stdout.startsWith('Lean (version '+version+',')){
    const reason=(tool.error as NodeJS.ErrnoException|undefined)?.code==='ENOENT'?'lean: command not found':'Lean version unavailable';
    console.log(environmentUnavailableMarker+' '+reason+'. Install Lean '+version+' on the check host and re-check.');
    process.exitCode=ENVIRONMENT_UNAVAILABLE_EXIT;
    return;
  }
  const audit=spec.theorems.map(name=>'#print axioms '+name).join('\n');
  const report=execFileSync('lean',['--stdin'],{...options,input:inputs[0]+'\n'+audit+'\n'}).trim().replaceAll('\r\n','\n');
  auditTheorems(spec.theorems,report);
  console.log(report);
  const result=spawnSync(process.execPath,[process.argv[1]!,'--compare',spec.conformance],
    {...options,stdio:['ignore','inherit','inherit','pipe']});
  if(result.error)throw result.error;
  const count=result.output[3]??'';
  if(result.status!==0||!/^\d+$/.test(count)||Number(count)<1)
    throw Error('Conformance check did not complete successfully: '+spec.conformance);
  console.log('Passed comparisons: '+count);
}

try{
  if(process.argv[2]==='--compare')await compare(process.argv[3]!);
  else verify(JSON.parse(process.argv[2]!));
}catch(error){
  if(error&&typeof error==='object'&&'stdout' in error&&error.stdout)console.error(String(error.stdout));
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
