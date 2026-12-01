import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,realpathSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';

export interface CopilotSettingsSnapshot {files:{path:string;sha256:string|null}[]}

/** Copy settings, never authentication files, into an already-created fixture home. */
export function copyCopilotTestSettings(sourceHome:string,testHome:string):CopilotSettingsSnapshot{
 const canonical=(path:string)=>process.platform==='win32'?realpathSync.native(path).toLowerCase():realpathSync.native(path);
 assert.notEqual(canonical(sourceHome),canonical(testHome),'Test settings require a separate isolated home');
 const settings=['config.json','settings.json'].map(name=>{
  const path=join(sourceHome,name);return {name,path,bytes:existsSync(path)?readFileSync(path):undefined};
 });
 assert.ok(settings.some(file=>file.bytes!==undefined),'Native Copilot settings are unavailable; do not invent a test permission profile');
 const files=settings.map(({name,path,bytes})=>{
  if(bytes!==undefined)writeFileSync(join(testHome,name),bytes);
  return {path,sha256:bytes===undefined?null:createHash('sha256').update(bytes).digest('hex')};
 });
 return {files};
}

export function assertCopilotSettingsPreserved(snapshot:CopilotSettingsSnapshot){
 for(const file of snapshot.files){
  const actual=existsSync(file.path)?createHash('sha256').update(readFileSync(file.path)).digest('hex'):null;
  assert.equal(actual,file.sha256,'User Copilot settings changed during qualification');
 }
}
