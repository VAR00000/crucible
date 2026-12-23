import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync,openSync,readSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {processIdentity} from '../../src/platform/process-identity.ts';
import type {BackendBinding} from '../../src/agents/backend-config.ts';
import {assertGuardedPublicCodex,type GuardedPublicCodex} from './codex-public-policy.ts';
import {assertCopilotSettingsPreserved,type CopilotSettingsSnapshot} from './copilot-settings.ts';

export interface PublicProviderPolicy {
 home:string;app:string;guarded:GuardedPublicCodex;nativeTestPolicy:{catalog:string;sha256:string};
 copilot:{executable:string;sha256:string;files:{path:string;sha256:string}[];userSettings:CopilotSettingsSnapshot};
 providerHashes:{path:string;sha256:string|null}[];
}
export function publicPolicyDigest(path:string){
 const hash=createHash('sha256'),file=openSync(path,'r'),buffer=Buffer.alloc(64*1024);
 try{for(let length;(length=readSync(file,buffer,0,buffer.length,null))>0;)hash.update(buffer.subarray(0,length));}finally{closeSync(file);}
 return hash.digest('hex');
}
export function validatePublicProviderPolicy(control:PublicProviderPolicy){
 assertGuardedPublicCodex(control.guarded);
 assert.equal(publicPolicyDigest(control.nativeTestPolicy.catalog),control.nativeTestPolicy.sha256);
 assert.equal(publicPolicyDigest(control.copilot.executable),control.copilot.sha256);
 for(const file of control.copilot.files)assert.equal(publicPolicyDigest(file.path),file.sha256,'Copilot test policy changed');
 assertCopilotSettingsPreserved(control.copilot.userSettings);
 for(const file of control.providerHashes)assert.equal(existsSync(file.path)?publicPolicyDigest(file.path):null,file.sha256,'User configuration changed');
 const settings=JSON.parse(readFileSync(join(control.home,'settings.json'),'utf8'));
 for(const [name,enabled] of Object.entries(settings.enabledPlugins??{}))if(name.includes('test-model-policy'))assert.notEqual(enabled,false,'Copilot test policy is disabled');
}
export function claimPublicProviderRun(root:string){
 writeFileSync(join(root,'run-started.json'),JSON.stringify({at:new Date().toISOString(),pid:process.pid,identity:processIdentity(process.pid)}),{flag:'wx'});
}

/** The real public CLI and model-free stand-ins use the same guarded native launcher. */
export function publicProviderLauncherSource(control:PublicProviderPolicy&{root:string;core:string},
 lifetime:{job:string;owner:string},args:string[],path:string,expected:BackendBinding){
 const extension=import.meta.url.endsWith('.ts')?'ts':'js';
 return `
 import assert from 'node:assert/strict';
 import {writeFileSync} from 'node:fs';
 import {attachWorkerJob} from ${JSON.stringify(new URL('../../src/platform/windows-job.'+extension,import.meta.url).href)};
 import {processIdentity} from ${JSON.stringify(new URL('../../src/platform/process-identity.'+extension,import.meta.url).href)};
 import {readBackendConfiguration} from ${JSON.stringify(new URL('../../src/agents/backend-config.'+extension,import.meta.url).href)};
 import {validatePublicProviderPolicy} from ${JSON.stringify(import.meta.url)};
 const identity=processIdentity(process.pid);attachWorkerJob(${JSON.stringify(lifetime.job)},process.pid,identity);
 writeFileSync(${JSON.stringify(lifetime.owner)},JSON.stringify({job:${JSON.stringify(lifetime.job)},pid:process.pid,identity}));
 const control=${JSON.stringify(control)};validatePublicProviderPolicy(control);
 const configuration=readBackendConfiguration(control.app);assert.ok(configuration);
 for(const tuple of Object.values(configuration.roles))assert.deepEqual(tuple,${JSON.stringify(expected)});
 process.env.LOCALAPPDATA=control.app;process.env.COPILOT_HOME=control.home;process.env.HERDR_CORE_PATH=control.core;
 process.env.PATH=${JSON.stringify(path)};process.env.COPILOT_AUTO_UPDATE='false';process.env.COPILOT_CLI_VERSION='1.0.105';
 process.env.HERDR_APP_PATH=${JSON.stringify(join(control.root,'no-desktop.exe'))};process.env.HERDR_FACTORY_AUTO_UPDATE='0';
 process.argv=${JSON.stringify(args)};await import(${JSON.stringify(pathToFileURL(args[1]!).href)});
 `;
}
