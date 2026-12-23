import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,relative,sep} from 'node:path';
import {skippedCapture,type AppEvidenceSpec} from './checks/app-evidence.ts';
import {commandLaunch,windowsExecutablePath} from './platform/windows-command.ts';

/**
 * Runs the project's capture command with CRUCIBLE_EVIDENCE_DIR set, then lists what it saved in `evidence.json` beside
 * that directory. The Verifier reads the list, so only `maxImages` screenshots reach its context.
 */
const image=/\.(?:png|jpe?g|webp|gif)$/i;
try{
  const spec=JSON.parse(process.argv[2]??'') as AppEvidenceSpec;
  const {HERDR_CHECK_BASE:base,HERDR_CHECK_CANDIDATE:candidate,CRUCIBLE_EVIDENCE_DIR:assigned}=process.env;
  // Outside the Runner's check (a Developer's own run, setup verification) the files go to a scratch directory.
  const directory=assigned??join(mkdtempSync(join(tmpdir(),'crucible-evidence-')),'evidence');
  const list=(value:object)=>writeFileSync(join(dirname(directory),'evidence.json'),JSON.stringify({candidate,...value},null,2)+'\n');
  rmSync(directory,{recursive:true,force:true});
  mkdirSync(directory,{recursive:true});
  const skipped=skippedCapture(spec,process.cwd(),base,candidate);
  if(skipped){console.log(skipped);list({skipped,images:[],files:[]});}
  else{
    const {executable:command,args}=spec.command;
    const executable=process.platform==='win32'?windowsExecutablePath(command,process.cwd())??command:command;
    const env={...process.env,CRUCIBLE_EVIDENCE_DIR:directory};
    const launch=commandLaunch(executable,args,process.cwd(),env);
    const child=spawn(launch.executable,launch.args,{stdio:'inherit',env,windowsHide:true,windowsVerbatimArguments:launch.windowsVerbatimArguments});
    const status=await new Promise<number>((resolve,reject)=>{
      child.on('error',reject);
      child.on('close',(code,signal)=>signal?reject(Error(`Capture terminated by ${signal}`)):resolve(code??1));
    });
    const saved=(readdirSync(directory,{recursive:true}) as string[]).map(name=>join(directory,name))
      .filter(path=>statSync(path).isFile()).map(path=>relative(dirname(directory),path).split(sep).join('/')).sort();
    const images=saved.filter(path=>image.test(path)),kept=images.slice(0,spec.maxImages),omitted=images.slice(spec.maxImages);
    list({images:kept,files:saved.filter(path=>!image.test(path)),...(omitted.length?{omittedImages:omitted}:{})});
    // Nothing follows a failed run's output: an unreachable environment is recognised by its last line.
    if(status)process.exitCode=status;
    else if(!saved.length){
      console.log('The capture command saved nothing in CRUCIBLE_EVIDENCE_DIR.');
      process.exitCode=1;
    }else console.log(`Evidence: ${kept.length} screenshot(s), ${saved.length-images.length} file(s) in ${directory}`+
      (omitted.length?`; ${omitted.length} screenshot(s) over maxImages left out`:''));
  }
}catch(error){
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
