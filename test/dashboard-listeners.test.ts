import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {createServer,type AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {dashboardListeners,dashboardPort,helperListeners,mergeListeners,netstatListeners} from '../src/dashboard-launch.ts';
import {linuxLoopbackPorts} from '../src/platform/linux-listeners.ts';
import {withWindowsJobExecutable} from '../src/platform/windows-job.ts';

// Windows 11 build 26220 (#863): netstat printed garbled listener states and left the dashboard's socket out entirely,
// while Get-NetTCPConnection showed it with a blank state. These lines replay that machine's output.
const build26220Netstat=[
  '',
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:445            0.0.0.0:0              FIN_WAIT_1      4',
  '  TCP    0.0.0.0:2869           0.0.0.0:0              CLOSED          4',
  '  TCP    127.0.0.1:7233         0.0.0.0:0              LISTENING       5120',
  '  TCP    127.0.0.1:51000        127.0.0.1:7233         ESTABLISHED     8528',
  '  TCP    [::1]:7233             [::]:0                 LISTENING       5120',
].join('\r\n');

test('production scenario #863: the dashboard listener missing from netstat is still found in the TCP table',()=>{
  const netstat=netstatListeners(build26220Netstat);
  assert.deepEqual(netstat.filter(item=>item.port===8240),[],'netstat leaves the dashboard out');
  assert.ok(netstat.some(item=>item.port===445&&item.pid===4),'any state counts while the remote end is unset');
  assert.ok(!netstat.some(item=>item.port===51000),'a connected socket is no listener');
  const table=helperListeners('0.0.0.0 445 4\r\n127.0.0.1 8240 8528\r\n127.0.0.1 7233 5120\r\n[::1] 7233 5120\r\n');
  const merged=mergeListeners(table,netstat);
  assert.deepEqual(merged.filter(item=>item.port===8240),[{address:'127.0.0.1',port:8240,pid:8528}]);
  assert.equal(merged.filter(item=>item.port===7233&&item.address==='127.0.0.1').length,1,'each socket once');
  assert.deepEqual(mergeListeners(undefined,netstat),netstat,'an older helper without the table leaves netstat alone');
  assert.deepEqual(helperListeners('Invalid worker job command\n'),[]);
});

test('the Windows helper reports a live loopback listener with its process',{skip:process.platform!=='win32'&&'Windows TCP table'},async t=>{
  const server=createServer();
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port}=server.address() as AddressInfo;
  const table=helperListeners(withWindowsJobExecutable(path=>execFileSync(path,['tcp-listeners'],{encoding:'utf8',windowsHide:true})));
  assert.ok(table.some(item=>item.address==='127.0.0.1'&&item.port===port&&item.pid===process.pid),JSON.stringify(table.filter(item=>item.port===port)));
  assert.ok(dashboardListeners().some(item=>item.address==='127.0.0.1'&&item.port===port&&item.pid===process.pid));
  assert.ok(table.every(item=>Number.isInteger(item.port)&&item.port>0&&item.port<=65535&&Number.isInteger(item.pid)));
});

test('a dashboard passes over a port that another Linux user holds',()=>{
  // The other user's socket is in the kernel's table without a PID this user can see, so the listeners leave it out.
  const mine=[{address:'127.0.0.1',port:8241}],held=new Set([8240,8241]);
  assert.equal(dashboardPort({preferred:8240,sockets:mine,held}),8242);
  assert.equal(dashboardPort({preferred:8240,reserved:8242,sockets:mine,held}),8243,'the port kept for the default state stays free');
  assert.equal(dashboardPort({preferred:8250,sockets:mine,held}),8250,'the recorded port comes first');
  assert.equal(dashboardPort({expected:8240,preferred:8240,sockets:mine,held}),undefined,'a configured port is never swapped for another');
  assert.equal(dashboardPort({expected:8300,preferred:8240,sockets:mine,held}),8300);
  // Without that table (Windows), the listeners decide: an address that does not collide leaves the port free.
  assert.equal(dashboardPort({preferred:8240,sockets:[{address:'0.0.0.0',port:8240},{address:'192.0.2.1',port:8241}],held:new Set()}),8241);
  assert.equal(dashboardPort({preferred:8240,sockets:[],held:new Set(Array.from({length:20},(_,index)=>8240+index))}),undefined);
});

test('a new dashboard asks the Linux port table, and only for its own address',{skip:process.platform!=='linux'&&'Linux TCP table'},async t=>{
  const listen=async(address:string)=>{
    const server=createServer();
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    server.listen(0,address);
    await once(server,'listening');
    return (server.address() as AddressInfo).port;
  };
  // `sockets` is empty, as it is for another user's process.
  for(const address of ['127.0.0.1','0.0.0.0']){
    const port=await listen(address);
    assert.ok(linuxLoopbackPorts().has(port),address);
    assert.notEqual(dashboardPort({preferred:port,sockets:[]}),port,address);
  }
  // A proxy on the machine's network address leaves 127.0.0.1 free.
  const other=await listen('127.0.0.2');
  assert.equal(dashboardPort({preferred:other,sockets:[]}),other);
  // The IPv6 table, for a machine without IPv6: ::, ::ffff:127.0.0.1 and ::1, which does not collide.
  const table=join(mkdtempSync(join(tmpdir(),'hf-tcp6-')),'tcp6'),rest='00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 0 0 ';
  t.after(()=>rmSync(dirname(table),{recursive:true,force:true}));
  writeFileSync(table,['header',`0: 00000000000000000000000000000000:2030 ${rest}11 1`,`1: 0000000000000000FFFF00000100007F:2031 ${rest}12 1`,
    `2: 00000000000000000000000001000000:2032 ${rest}13 1`].join('\n'));
  assert.deepEqual([...linuxLoopbackPorts([table])],[8240,8241]);
});
