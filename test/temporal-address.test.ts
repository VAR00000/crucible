import './require-harness.ts';
import assert from 'node:assert/strict';
import {createServer,type AddressInfo} from 'node:net';
import {once} from 'node:events';
import {test} from 'node:test';
import {Connection} from '@temporalio/client';
import {directAddress} from '../src/platform/temporal-address.ts';

const listener=async()=>{
  const seen={count:0},server=createServer(socket=>{seen.count++;socket.on('error',()=>{});socket.destroy();}).listen(0,'127.0.0.1');
  await once(server,'listening');
  return {seen,address:'127.0.0.1:'+(server.address() as AddressInfo).port,close:()=>server.close()};
};

test('a Temporal server on this machine is reached without the proxy (#1229)',async t=>{
  const names=['https_proxy','http_proxy','grpc_proxy','no_proxy','no_grpc_proxy','HTTPS_PROXY','HTTP_PROXY','NO_PROXY'];
  const before=names.map(name=>[name,process.env[name]] as const);
  t.after(()=>{for(const [name,value] of before)if(value===undefined)delete process.env[name];else process.env[name]=value;});
  for(const name of names)delete process.env[name];
  const proxy=await listener(),temporal=await listener();
  t.after(()=>{proxy.close();temporal.close();});
  process.env.https_proxy='http://'+proxy.address;
  await assert.rejects(Connection.connect({...directAddress(temporal.address),connectTimeout:1_000}));
  assert.ok(temporal.seen.count>0,'the server itself is asked');
  assert.equal(proxy.seen.count,0);
  // A server elsewhere keeps the proxy its owner set.
  await assert.rejects(Connection.connect({...directAddress('temporal.example:7233'),connectTimeout:1_000}));
  assert.ok(proxy.seen.count>0);
});

test('only addresses of this machine go around the proxy',()=>{
  for(const address of ['127.0.0.1:7233','127.1.2.3:1','localhost:7233','LOCALHOST','[::1]:7233'])assert.ok(directAddress(address).channelArgs,address);
  for(const address of ['temporal.example:7233','localhost.example:7233','10.0.0.1:7233'])assert.deepEqual(directAddress(address),{address});
});
