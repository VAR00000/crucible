import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Metadata} from '@grpc/grpc-js';
import {Connection} from '@temporalio/client';
import {readbackUnavailable} from '../src/work/temporal-rpc.ts';

/** What Temporal 1.33 answers while it cannot reach its database: UNKNOWN, with its own cause replaced by a hash. */
const grpcError=(code:number,details:string)=>Object.assign(new Error(code+' UNKNOWN: '+details),{code,details,metadata:new Metadata()});
const databaseAway=()=>grpcError(2,'something went wrong, please retry (ec0cf118)');

test('only Temporal\'s own request to retry makes an UNKNOWN answer an unavailable service (#1336)',()=>{
  assert.equal(readbackUnavailable(databaseAway()),true);
  assert.equal(readbackUnavailable(Error('readiness failed',{cause:databaseAway()})),true);
  assert.equal(readbackUnavailable(grpcError(2,'workflow code failed')),false);
  assert.equal(readbackUnavailable(grpcError(13,'something went wrong, please retry (ec0cf118)')),false);
});

test('a worker start recovers the retained service when Temporal cannot reach its database (#1336)',async t=>{
  const {connectWorker}=await import(new URL('../src/temporal/worker-startup.mjs',import.meta.url).href);
  let away=true,recoveries=0;
  t.mock.method(Connection,'lazy',()=>({
    ensureConnected:async()=>{},close:async()=>{},
    withDeadline:async(_:number,call:()=>unknown)=>call(),
    workflowService:{describeNamespace:async()=>{if(away)throw databaseAway();return {};}},
  }));
  await connectWorker('127.0.0.1:7233','default',async()=>{recoveries++;away=false;return true;},undefined);
  assert.equal(recoveries,1);
});
