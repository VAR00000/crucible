import {testModel} from '../../src/install/test-model.ts';
import {mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import type {CliCommand} from '../../src/platform/cli-runtime.ts';
import {publicPolicyDigest} from './public-provider-policy.ts';

export interface CopilotMetadataBinding {
 session:string;reasoning:'low'|'high';planningWorkspace?:string;excludeReviewTools?:true;
}

/** Test-only native launch: remove the factory's initial prompt before CLI entry. */
export function writeCopilotMetadataGate(directory:string,native:CliCommand,binding:CopilotMetadataBinding){
 if(!/^[a-f\d-]{36}$/i.test(binding.session))throw Error('Metadata gate requires the exact native checkpoint session');
 if(binding.reasoning!=='low'&&binding.reasoning!=='high')throw Error('Metadata gate requires an explicit expected effort');
 if(binding.planningWorkspace!==undefined&&(!isAbsolute(binding.planningWorkspace)||binding.reasoning!=='low'))
  throw Error('Planning metadata requires an absolute workspace and low effort');
 const planningWorkspace=binding.planningWorkspace===undefined?undefined:realpathSync.native(binding.planningWorkspace);
 const root=resolve(directory);mkdirSync(root,{recursive:true});
 const script=join(root,'metadata-gate.mjs'),receipt=join(root,'launch.json');
 const source=`
  import assert from 'node:assert/strict';
  import {spawn} from 'node:child_process';
  import {writeFileSync,renameSync,readFileSync,realpathSync} from 'node:fs';
  import {createHash} from 'node:crypto';
  import {isAbsolute} from 'node:path';
  import {processIdentity} from ${JSON.stringify(new URL('../../src/platform/process-identity.ts',import.meta.url).href)};
  const native=${JSON.stringify(native)},receipt=${JSON.stringify(receipt)},binding=${JSON.stringify(binding)};
  const planningWorkspace=${JSON.stringify(planningWorkspace)};
  assert.equal(createHash('sha256').update(readFileSync(native.executable)).digest('hex'),${JSON.stringify(publicPolicyDigest(native.executable))});
  if(planningWorkspace!==undefined)assert.equal(realpathSync.native(process.cwd()),planningWorkspace,'Planning metadata workspace changed');
  const args=process.argv.slice(2),forward=[],options=new Map();
  let trustFolder=false,reviewToolsExcluded=false;
  const valued=new Set(['--model','--reasoning-effort','--plugin-dir','--session-id','--name','--add-dir','-i']);
  const flags=new Set(['--no-auto-update','--no-ask-user','--yolo','--experimental']);
  for(let index=0;index<args.length;index++){
   const arg=args[index];
   if(valued.has(arg)){
    const value=args[++index];assert.ok(value&&!value.startsWith('-'),'Missing metadata option value');
    const values=options.get(arg)??[];values.push(value);options.set(arg,values);
    if(arg!=='-i')forward.push(arg,value);
   }else if(arg==='--excluded-tools'){
    assert.ok(binding.excludeReviewTools&&!reviewToolsExcluded,'Unexpected verifier tool exclusions');
    assert.deepEqual(args.slice(index+1,index+3),['task','write_agent'],'Verifier tool exclusions changed');
    forward.push(arg,...args.slice(index+1,index+3));index+=2;reviewToolsExcluded=true;
   }else if(arg==='--trust-folder'){
    assert.ok(planningWorkspace!==undefined&&!trustFolder,'Unexpected planning trust flag');trustFolder=true;
   }else{assert.ok(flags.has(arg),'Unexpected metadata entrypoint or option');forward.push(arg);}
  }
  assert.equal(trustFolder,planningWorkspace!==undefined,'Planning metadata is missing its prepared trust flag');
  assert.equal(reviewToolsExcluded,binding.excludeReviewTools===true,'Verifier metadata is missing its tool exclusions');
  const one=name=>{const values=options.get(name);assert.equal(values?.length,1,'Missing or duplicate '+name);return values[0];};
  assert.equal(one('--model'),'${testModel.modelId}');assert.equal(one('--reasoning-effort'),binding.reasoning);
  assert.equal(one('--session-id'),binding.session,'Metadata reopen must use the exact retained checkpoint session');
  const promptSha256=createHash('sha256').update(one('-i')).digest('hex');
  assert.ok(options.get('--plugin-dir')?.length,'Metadata prompt fence must be supplied');
  for(const path of [...(options.get('--plugin-dir')??[]),...(options.get('--add-dir')??[])])assert.ok(isAbsolute(path));
  const child=spawn(native.executable,[...native.args,...forward],{stdio:'inherit',windowsHide:true});
  const record=()=>{const value={wrapperPid:process.pid,wrapperIdentity:processIdentity(process.pid),
   nativePid:child.pid,nativeIdentity:processIdentity(child.pid),session:one('--session-id'),initialPromptRemoved:true,promptSha256,
   model:'${testModel.modelId}',reasoning:one('--reasoning-effort')};
   assert.ok(value.nativeIdentity);writeFileSync(receipt+'.tmp',JSON.stringify(value));renameSync(receipt+'.tmp',receipt);};
  child.once('spawn',record);child.once('error',error=>{console.error(String(error));process.exitCode=1;});
  child.once('exit',code=>{process.exitCode=code??1;});
 `;
 writeFileSync(script,source);
 return {command:{executable:process.execPath,args:[script]},receipt,native,binding,nativeHash:publicPolicyDigest(native.executable),
  files:[{path:script,sha256:publicPolicyDigest(script)}]};
}
