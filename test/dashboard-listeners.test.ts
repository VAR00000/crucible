import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer,type AddressInfo} from 'node:net';
import {test} from 'node:test';
import {dashboardListeners,helperListeners,mergeListeners,netstatListeners} from '../src/dashboard-launch.ts';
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
