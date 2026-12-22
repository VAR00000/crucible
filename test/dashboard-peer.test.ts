import './require-harness.ts';
import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {execFileSync,spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {createConnection,createServer,type AddressInfo,type Server,type Socket} from 'node:net';
import {request as httpRequest} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {ownerOrigin} from '../src/platform/dashboard-auth.ts';
import {linuxPeerUser,parseProcTcp,peerMayMintSession,peerRow} from '../src/dashboard/dashboard-peer.ts';
import {withWindowsJobExecutable} from '../src/platform/windows-job.ts';
import {dashboardFixturePort,fixtureStates} from './dashboard-fixtures.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const header='  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
const table=[header,
  '   0: 0100007F:1F50 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 11111 1 0000 100 0 0 10 0',
  '   1: 0100007F:C350 0100007F:1F50 01 00000000:00000000 00:00000000 00000000  1001        0 22222 1 0000 100 0 0 10 0',
  '   2: 0100007F:C351 0100007F:1F50 01 00000000:00000000 00:00000000 00000000  1000        0 33333 1 0000 100 0 0 10 0',
  'garbage',''].join('\n');

test('the /proc tcp parser reads ports, state, uid and inode, and skips damaged lines',()=>{
  const rows=parseProcTcp(table);
  assert.deepEqual(rows.map(row=>[row.localPort,row.remotePort,row.state,row.uid,row.inode]),
    [[8016,0,'0A',1000,'11111'],[50000,8016,'01',1001,'22222'],[50001,8016,'01',1000,'33333']]);
  assert.deepEqual(parseProcTcp(''),[]);
});

test('the client end of a connection is the one row bound to the peer port and pointing at the dashboard port',()=>{
  const rows=parseProcTcp(table);
  assert.equal(peerRow(rows,50000,8016)?.uid,1001);
  assert.equal(peerRow(rows,8016,50000),undefined,'the listener side is not the peer');
  assert.equal(peerRow(rows,50000,9999),undefined);
  assert.equal(peerRow([...rows,...rows],50000,8016),undefined,'an ambiguous match is not trusted');
  const elsewhere=parseProcTcp([header,'   1: 0100007F:C350 0200000A:1F50 01 00000000:00000000 00:00000000 00000000  1001        0 22222 1 0000 100 0 0 10 0'].join('\n'));
  assert.equal(peerRow(elsewhere,50000,8016),undefined,'a connection that does not end at loopback is not the sign-in');
  const v6=parseProcTcp([header,'   1: 00000000000000000000000001000000:C350 00000000000000000000000001000000:1F50 01 00000000:00000000 00:00000000 00000000  1001        0 22222 1 0000 100 0 0 10 0'].join('\n'));
  assert.equal(peerRow(v6,50000,8016)?.uid,1001,'::1 is loopback');
});

async function connected():Promise<{server:Server;client:Socket;accepted:Socket}> {
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const accepted=once(server,'connection');
  const client=createConnection({host:'127.0.0.1',port:(server.address() as AddressInfo).port});
  await once(client,'connect');
  return {server,client,accepted:(await accepted)[0] as Socket};
}

test('a same-user peer on a real loopback socket is confirmed and a different uid is refused',{skip:process.platform!=='linux'&&'/proc/net/tcp'},async t=>{
  const {server,client,accepted}=await connected();
  t.after(()=>{client.destroy();accepted.destroy();server.close();});
  const socket={remotePort:accepted.remotePort!,localPort:accepted.localPort!};
  const peer=await linuxPeerUser(socket as Required<typeof socket>);
  assert.deepEqual(peer,{user:'same',pid:process.pid});
  assert.deepEqual(await linuxPeerUser(socket as Required<typeof socket>,undefined,process.getuid!()+1),{...peer,user:'other'});
  assert.deepEqual(await peerMayMintSession(accepted,{guard:()=>undefined}),{ok:true,pid:process.pid});
  const other=await peerMayMintSession(accepted,{lookup:()=>({user:'other',pid:process.pid}),guard:()=>undefined});
  assert.equal(other.ok,false);
  assert.match(other.ok?'':other.reason,/another account/);
  assert.equal((await linuxPeerUser({remotePort:1,localPort:2})).user,'unknown');
});

test('a peer that is not confirmed, has no process, or is a worker or a superagent is refused',async()=>{
  const socket={remotePort:50000,localPort:8016};
  const refused=async(options:Parameters<typeof peerMayMintSession>[1],socketValue:Parameters<typeof peerMayMintSession>[0]=socket)=>{
    const verdict=await peerMayMintSession(socketValue,options);
    assert.equal(verdict.ok,false);
    return verdict.ok?'':verdict.reason;
  };
  assert.match(await refused({lookup:()=>({user:'unknown'})}),/could not be confirmed/);
  assert.match(await refused({lookup:()=>({user:'same'})}),/could not be identified/);
  assert.match(await refused({lookup:()=>{throw Error('access denied');}}),/access denied/);
  assert.match(await refused({lookup:()=>({user:'same',pid:7}),guard:pid=>pid===7?'The request comes from a superagent session.':undefined}),/superagent/);
  assert.match(await refused({},{}),/no ports/);
  assert.match(await refused({lookup:()=>({user:'denied',pid:7})}),/would not say which account/);
  assert.match(await refused({lookup:async()=>({user:'same',pid:7}),guard:async()=>'The request comes from a superagent session.'}),/superagent/,'async lookups and guards are awaited');
  assert.deepEqual(await peerMayMintSession(socket,{lookup:()=>({user:'same',pid:7}),guard:()=>undefined}),{ok:true,pid:7});
});

test('the Windows helper names the peer process and its account from the TCP table',{skip:process.platform!=='win32'&&'Windows TCP table and tokens'},async t=>{
  const {server,client,accepted}=await connected();
  t.after(()=>{client.destroy();accepted.destroy();server.close();});
  const run=(...args:string[])=>withWindowsJobExecutable(path=>execFileSync(path,['tcp-peer-user',...args],{encoding:'utf8',windowsHide:true})).trim();
  assert.equal(run(String(accepted.remotePort),String(accepted.localPort)),'same '+process.pid);
  assert.equal(run('1','2'),'unknown','a connection that is not in the table is not confirmed');
  const verdict=await peerMayMintSession(accepted,{guard:()=>undefined});
  assert.deepEqual(verdict,{ok:true,pid:process.pid});
});

const directory=mkdtempSync(join(tmpdir(),'hf-dashboard-peer-'));
const fixture=join(directory,'state.json'),app=join(directory,'app');
let dashboard:ChildProcess|undefined,port=0;
before(async()=>{
  mkdirSync(join(app,'herdr-factory'),{recursive:true});
  writeFileSync(join(app,'herdr-factory','config.json'),JSON.stringify({version:1}));
  writeFileSync(fixture,JSON.stringify(fixtureStates().approval));
  dashboard=spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--fixture',fixture,'--port','0'],
    {cwd:root,stdio:['ignore','pipe','inherit'],env:{...process.env,LOCALAPPDATA:app,HF_DASHBOARD_PEER_USER:'other'}});
  port=await dashboardFixturePort(dashboard);
});
after(async()=>{
  if(dashboard?.exitCode===null&&dashboard.signalCode===null){const exited=once(dashboard,'close');dashboard.kill();await exited;}
  rmSync(directory,{recursive:true,force:true});
});

test('a loopback request from another account gets no nonce, however well formed, and /api/dashboard stays on the cheap checks (#903)',async()=>{
  const host=new URL(ownerOrigin(fixture,port)).host;
  const call=(path:string,method='GET')=>new Promise<{status:number;body:string}>((resolve,reject)=>{
    const request=httpRequest({host:'127.0.0.1',port,path,method,headers:{host}},response=>{
      let text='';response.on('data',chunk=>text+=chunk);response.on('end',()=>resolve({status:response.statusCode!,body:text}));
    });
    request.once('error',reject);request.end();
  });
  assert.equal(JSON.parse((await call('/api/dashboard')).body).localSignIn,true,'the page is told from Host and Origin alone; the account is read when the button is used');
  const refused=await call('/api/local-signin');
  assert.equal(refused.status,403);
  assert.match(JSON.parse(refused.body).message,/another account/);
  assert.equal(JSON.parse(refused.body).nonce,undefined);
});
