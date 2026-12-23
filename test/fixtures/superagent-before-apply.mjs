import {writeSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {WatchQueue} from '../../src/superagent/watch-queue.ts';

const [state,id,operation,run,time]=process.argv.slice(2);
const queue=new WatchQueue(state,{autoOwnerWake:false});
const prepare=DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare=function(sql){
  const startsWith=operation==='claim'
    ?'UPDATE watch_superagent_work SET claim_name=?,claim_run=?'
    :'UPDATE watch_superagent_work SET handled=? WHERE seq=?';
  if(sql.startsWith(startsWith)){
    writeSync(1,'before-apply\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15_000);
    throw Error('Fixture was not stopped at the SQLite boundary');
  }
  return prepare.call(this,sql);
};
try{
  const actor={name:'lookout',run};
  if(operation==='claim')queue.superagents.claim(id,actor,Number(time));
  else queue.superagents.complete(id,actor,'Checked the fixture.',Number(time));
}finally{queue.close();}
