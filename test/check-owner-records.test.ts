import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {pruneDeadCheckOwners} from '../src/checks/check-owner-records.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {attachWorkerJob,inspectWorkerJob} from '../src/platform/windows-job.ts';

/*
 * Live run: the host lost power while a check ran. After the reboot the check's owner record named a process that no longer existed
 * (or whose PID another process had taken) and nothing removed it. A record whose owner and job are gone is dead and is pruned; a record
 * whose owner is the same process, or whose job still has members, stays. These cases run on Linux and Windows alike.
 */
const key=(letter:string)=>letter.repeat(64);
const id=(n:number)=>`${String(n).padStart(8,'0')}-0000-4000-8000-000000000000`;
const fixture=(t:{after:(fn:()=>void)=>void})=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-owner-records-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const write=(name:string,lines:string[])=>{writeFileSync(join(directory,name),lines.join('\n')+(lines.length?'\n':''));return join(directory,name);};
  return {directory,write};
};

test('a check owner record whose process is gone after a reboot is pruned, including a reused PID with another creation identity',t=>{
  const f=fixture(t);
  const live=processIdentity(process.pid)!;
  // The recorded process died with the host.
  const gone=f.write(key('a')+'.owner',[id(1),'2147483000','1']);
  // A PID reused after the reboot: the PID is alive but its creation identity is not the recorded owner's.
  const reused=f.write(key('b')+'.owner',[id(2),String(process.pid),String(BigInt(live)+1n)]);
  const exclusive=f.write('exclusive-'+key('c')+'.owner',[id(3),'2147483000','1']);
  // Torn by the power-off: a record that was renamed into place with no content.
  const torn=f.write(key('d')+'.owner',[]);
  const pruned=pruneDeadCheckOwners(f.directory);
  assert.equal(pruned.length,4);
  for(const path of [gone,reused,exclusive,torn])assert.equal(existsSync(path),false,path);
});

test('a check owner record whose process is alive, that is unproven, or that is no record stays',t=>{
  const f=fixture(t);
  const alive=f.write(key('a')+'.owner',[id(1),String(process.pid),processIdentity(process.pid)!]);
  const unproven=f.write(key('b')+'.owner',['not-a-job','x','y']);
  const other=join(f.directory,'notes.txt');
  writeFileSync(other,'keep');
  const staged=join(f.directory,key('c')+'.owner.'+id(9));
  writeFileSync(staged,'staging');
  assert.deepEqual(pruneDeadCheckOwners(f.directory),[]);
  for(const path of [alive,unproven,other,staged])assert.equal(existsSync(path),true,path);
});

test('a record whose owner exited keeps while its job still has a live member, and goes once the job is empty',async t=>{
  const f=fixture(t);
  const member=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  t.after(()=>{member.kill();inspectWorkerJob(job,true);});
  const job=randomUUID(),identity=processIdentity(member.pid!)!;
  attachWorkerJob(job,member.pid!,identity);
  // The owner process is gone; a descendant of its job is not.
  const path=f.write(key('e')+'.owner',[job,'2147483000','1']);
  assert.deepEqual(pruneDeadCheckOwners(f.directory),[]);
  assert.equal(existsSync(path),true);
  member.kill();
  const deadline=Date.now()+10_000;
  while(Date.now()<deadline&&inspectWorkerJob(job)>0)await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(pruneDeadCheckOwners(f.directory).length,1);
  assert.equal(existsSync(path),false);
});
