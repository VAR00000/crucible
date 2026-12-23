import {writeSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {remoteCi} from '../../src/checks/remote-ci.ts';

const [input,bare,denylist]=process.argv.slice(2);
const request=JSON.parse(input);
const prepare=DatabaseSync.prototype.prepare;
let completed=false;
DatabaseSync.prototype.prepare=function(sql){
  if(completed&&sql==='DELETE FROM ci_export_holder WHERE token=?'){
    writeSync(1,'before-release\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20_000);
    throw Error('Fixture was not stopped at the export release boundary');
  }
  return prepare.call(this,sql);
};
const driver=remoteCi({
  repository:url=>url==='https://github.com/'+request.check.export.repository+'.git'
    ?request.check.export.repository:undefined,
  inspect:async()=>{
    completed=true;
    return {status:'passed',conclusion:'success',run:{id:1,attempt:1,url:'https://example.invalid'}};
  },
},{exportUrl:()=>bare,denylist});
await driver.runExport(request,Date.now()+25_000,AbortSignal.timeout(25_000));
