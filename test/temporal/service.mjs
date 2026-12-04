import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, cpSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Connection, isGrpcDeadlineError, isGrpcServiceError } from '@temporalio/client';
import { localTemporalDeployment } from '../../deploy/temporal/compose-service.mjs';
import { temporalFixtureCli } from '../../src/temporal-fixture-path.ts';
import { checkEnvironment, checkInputFiles } from '../../src/check-environment.ts';
import { failedCheckOutput } from '../../src/check-output.ts';
import { readInvocationInput } from '../../src/invocation-input.ts';
import { writeScopedVerificationSource } from '../verification-slot-fixture.ts';
import { Context } from '@temporalio/activity';
import { createFactoryWorker } from '../../src/temporal/create-worker.mjs';
import { acquireDispatchSlotWithSample } from '../../src/temporal/triage-activities.mjs';
import { GB } from '../../src/parallelism.ts';

const execute = promisify(execFile);

/** Use the fixture repository's real dispatch slots with headroom for its controlled Node processes. */
export function acquireFixtureDispatchSlot(invocation, owner, workflowId, wait) {
  return acquireDispatchSlotWithSample(invocation, owner, workflowId, wait,
    () => ({ cores: 4, totalMemory: 16 * GB, freeMemory: 10 * GB, cpu: 0.2, at: Date.now() }));
}

/** Execute a fixture's short Node commands and retain the receipts read by the real assessment activities. */
export async function executeFixtureCommand(spec) {
  if(spec.executable!==process.execPath||spec.args[0]!=='-e')throw Error('Expected an isolated Node fixture command');
  const context=Context.current();
  const options={cwd:spec.cwd,windowsHide:true,timeout:15_000,signal:context.cancellationSignal};
  const beat=()=>context.heartbeat({invocation:spec.id,directory:spec.directory});
  beat();
  const heartbeat=setInterval(beat,1000);
  try{
    mkdirSync(spec.directory,{recursive:true});
    writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
    const checkInputs=spec.checkAdmission?checkInputFiles(spec):undefined;
    if(spec.checkAdmission)
      writeFileSync(join(spec.directory,'verification-started.json'),JSON.stringify({id:spec.id,checkInputs}));
    const input=readInvocationInput(spec);
    const processResult=execute(spec.executable,spec.args,options);
    writeFileSync(join(spec.directory,'started.json'),JSON.stringify({id:spec.id,startedAt:new Date().toISOString(),
      ...(spec.checkAdmission?{checkEnvironment:checkEnvironment()}:{})}));
    processResult.child.stdin?.end(input);
    const result=await processResult.catch(error=>{
      if(typeof error.code!=='number')throw error;
      return error;
    });
    const exitCode=result.code??0;
    writeFileSync(join(spec.directory,'stdout.log'),result.stdout);
    writeFileSync(join(spec.directory,'stderr.log'),result.stderr);
    writeFileSync(join(spec.directory,'result.json'),JSON.stringify({id:spec.id,exitCode,checkInputs}));
    return {state:'completed',directory:spec.directory,exitCode,...(exitCode?{output:failedCheckOutput(spec.directory)}:{})};
  }finally{clearInterval(heartbeat);}
}

export async function privateCheckRuntime(root, installer) {
  const runtime = join(root, 'runtime');
  mkdirSync(runtime);
  // The legacy publication entry remains part of the installed runtime.
  for (const path of ['src', 'experiments/temporal', 'package.json'])
    cpSync(join(installer, path), join(runtime, path), { recursive: true });
  symlinkSync(join(installer, 'node_modules'), join(runtime, 'node_modules'), 'junction');
  mkdirSync(join(runtime, 'scripts'));
  // Both the Temporal Activities and Core-created wrappers must use the private slot.
  // Preserve the native admission and per-invocation Job Object logic.
  const scope = crypto.randomUUID();
  writeScopedVerificationSource(join(installer, 'scripts', 'windows-job.cs'), join(runtime, 'scripts', 'windows-job.cs'), scope);
  const { HerdrAdapter } = await import(pathToFileURL(join(runtime, 'src', 'herdr.ts')).href);
  const activities = await import(pathToFileURL(join(runtime, 'src', 'temporal', 'activities.mjs')).href);
  return { adapter: new HerdrAdapter(), activities };
}

function startupLog(path, offset) {
  const file = openSync(path, 'r');
  try {
    const size = fstatSync(file).size;
    const position = Math.min(size, Math.max(offset, size - 4096));
    const bytes = Buffer.alloc(size - position);
    return bytes.subarray(0, readSync(file, bytes, 0, bytes.length, position)).toString('utf8').trim();
  } finally { closeSync(file); }
}

export async function availableFixturePort() {
  const socket = createServer();
  await new Promise((done, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', done);
  });
  const port = socket.address().port;
  await new Promise(done => socket.close(done));
  return port;
}

export async function waitForFixtureNamespace(connection, deadline, namespace = 'default') {
  const workflowId = 'fixture-readiness-' + randomUUID();
  const requestId = randomUUID();
  while (true) {
    try {
      await connection.withDeadline(deadline, async () => {
        await connection.workflowService.describeNamespace({ namespace });
        await connection.workflowService.listWorkflowExecutions({ namespace, pageSize: 1 });
        // Namespace and visibility reads can work before history accepts a workflow start.
        const { runId } = await connection.workflowService.startWorkflowExecution({
          namespace, workflowId, requestId, taskQueue: { name: workflowId },
          workflowType: { name: 'FixtureReadiness' }, workflowExecutionTimeout: { seconds: 30 },
        });
        await connection.workflowService.terminateWorkflowExecution({
          namespace, workflowExecution: { workflowId, runId },
        });
      });
      return;
    } catch (cause) {
      const remaining = deadline - Date.now();
      if (!isGrpcServiceError(cause) || cause.code !== 5 || remaining <= 0) {
        throw new Error(`Temporal fixture namespace '${namespace}' did not become ready: ${String(cause)}`, { cause });
      }
      await delay(Math.min(200, remaining));
    }
  }
}

function fixtureConnection(address, readinessTimeoutMs) {
  // Recorded team histories can exceed the normal 4 MiB response cap.
  return Connection.lazy({ address, connectTimeout: readinessTimeoutMs,
    channelArgs: { 'grpc.enable_http_proxy': 0, 'grpc.max_receive_message_length': -1 } });
}

export async function connectFixture(address, { readinessTimeoutMs = 35_000, verifyEndpoint } = {}) {
  const connection = fixtureConnection(address, readinessTimeoutMs);
  const deadline = Date.now() + readinessTimeoutMs;
  try {
    await connection.ensureConnected();
    await verifyEndpoint?.(connection);
    await waitForFixtureNamespace(connection, deadline);
    return connection;
  } catch (error) {
    await connection.close();
    throw error;
  }
}

export async function service(root, { port, readinessTimeoutMs = 35_000, persistent = true } = {}) {
  const verifyListener = process.platform === 'win32';
  port ??= await availableFixturePort();
  const path = join(root, 'temporal-service.log');
  const executable = temporalFixtureCli(fileURLToPath(new URL('../../', import.meta.url)), process.cwd());
  const logfile = openSync(path, 'a');
  const offset = fstatSync(logfile).size;
  let child;
  try {
    const storage = persistent ? ['--db-filename', join(root, 'temporal.sqlite')] : [];
    child = spawn(executable, ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless', ...storage],
      { env: { ...process.env, GOMAXPROCS: process.env.GOMAXPROCS ?? '2' },
        windowsHide: true, stdio: ['ignore', logfile, logfile] });
  } finally { closeSync(logfile); }

  let spawnError;
  child.once('error', error => { spawnError = error; });
  const closed = new Promise(done => child.once('close', (code, signal) => done({ code, signal })));
  const stop = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  };
  const address = `127.0.0.1:${port}`;
  const connection = fixtureConnection(address, readinessTimeoutMs);
  const deadline = Date.now() + readinessTimeoutMs;
  const ready = async () => {
    await connection.ensureConnected();
    if (verifyListener) {
      const { stdout } = await execute('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 5_000 });
      const owned = stdout.split(/\r?\n/).some(row => {
        const [protocol, local, remote, , pid] = row.trim().split(/\s+/);
        return protocol === 'TCP' && local === address && remote === '0.0.0.0:0' && Number(pid) === child.pid;
      });
      if (!owned) throw new Error(`Temporal listener at ${address} does not belong to fixture process ${child.pid}`);
    }
    await waitForFixtureNamespace(connection, deadline);
  };
  try {
    await Promise.race([
      ready(),
      closed.then(({ code, signal }) => {
        throw spawnError ?? new Error(`Temporal service exited with ${code ?? signal}`);
      }),
    ]);
    return { address, port, child, connection, close: async () => {
      try { await connection.close(); }
      finally { await stop(); }
    } };
  } catch (cause) {
    try { await connection.close(); }
    finally { await stop(); }
    const details = startupLog(path, offset) || 'No output from this service attempt';
    throw new Error(`Temporal fixture startup failed at ${address}. ${String(cause)}\n${path}\n${details}`, { cause });
  }
}

/** A private namespace (default on a file's own server). Cases use distinct queues unless they share a worker. */
export function sharedTemporalService(activities) {
  let started, previous;
  async function close() {
    const pending = started;
    started = undefined;
    // The test awaiting startup owns its error. A failed startup has already stopped its child.
    const server = await pending?.catch(() => undefined);
    await server?.close();
  }
  after(close);
  beforeEach(async t => {
    // Let the previous case finish its worker cleanup before stopping the service it used.
    if (previous && !previous.passed) await close();
    previous = t;
  });
  return () => started ??= start();

  async function start() {
    const server = await service(mkdtempSync(join(tmpdir(), 'hf-temporal-file-')), { persistent: false });
    if (!activities) return server;
    let connection;
    try {
      const { NativeConnection } = await import('@temporalio/worker');
      connection = await NativeConnection.connect({ address: server.address });
      const taskQueue = crypto.randomUUID();
      const worker = await createFactoryWorker({ connection, taskQueue, shutdownForceTime: 10_000,
        ...await factoryWorkflows(), activities });
      const running = worker.run();
      void running.catch(() => {});
      return { ...server, taskQueue,
        run: work => Promise.race([work(), running.then(() => { throw Error('Shared fixture worker exited early'); })]),
        close: async () => {
          try {
            if (worker.getState() === 'RUNNING') worker.shutdown();
            await running;
          } finally {
            try { await connection.close(); } finally { await server.close(); }
          }
        },
      };
    } catch (error) {
      try { await connection?.close(); } finally { await server.close(); }
      throw error;
    }
  }
}

export function postgresService(root,projectName){
  const directory=join(root,'postgres-service');
  // A local VM can forward one known fixture port to the Windows host.
  const fixedPort=process.env.HERDR_TEMPORAL_FIXTURE_PORT;
  const env={...process.env,HERDR_TEMPORAL_PORT:fixedPort??'',HERDR_TEMPORAL_UI_PORT:''};
  delete env.HERDR_TEMPORAL_DB_PASSWORD;
  const deployment=localTemporalDeployment({directory,projectName,env});
  const temporalContainer=()=>deployment.run('ps','--quiet','temporal').trim();
  let namespaceId,lastAddress;
  return {
    async start(){
      const address=await deployment.ensureReady();
      const connection=await connectFixture(address,{
        verifyEndpoint:fixedPort?async connection=>{
          const observed=await connection.withDeadline(Date.now()+5_000,()=>connection.workflowService.describeNamespace({namespace:'default'}));
          const id=observed.namespaceInfo?.id;
          if(!id||(namespaceId&&namespaceId!==id)||(lastAddress&&lastAddress!==address)){
            throw Error('Forwarded endpoint does not match the retained Compose namespace');
          }
          namespaceId=id;
          lastAddress=address;
        }:undefined,
      });
      return {address,connection,close:()=>connection.close()};
    },
    temporalContainer,
    stopPostgres(){
      const container=temporalContainer();
      if(!container)throw Error('The isolated Temporal frontend is not running');
      deployment.run('stop','postgres');
      if(temporalContainer()!==container||deployment.run('ps','--quiet','postgres').trim()){
        throw Error('The fixture did not isolate the PostgreSQL outage');
      }
    },
    async removeContainers(){
      deployment.run('down');
      if(!fixedPort)return;
      const connection=Connection.lazy({address:lastAddress,connectTimeout:3_000,
        channelArgs:{'grpc.enable_http_proxy':0}});
      try{
        await connection.withDeadline(Date.now()+3_000,()=>connection.workflowService.describeNamespace({namespace:'default'}));
      }catch(error){
        if(isGrpcDeadlineError(error)||isGrpcServiceError(error)&&error.code===14)return;
        throw error;
      }finally{await connection.close();}
      throw Error('Forwarded endpoint still serves Temporal requests after the fixture containers were removed');
    },
    close(){
      deployment.run('down','--volumes');
      rmSync(directory,{recursive:true,force:true});
    },
  };
}

const bundles = new Map();
let bundleFile;
/**
 * Worker options for the factory workflows, bundled once per test process: bundling takes seconds and every
 * Worker in a file otherwise repeats it. The code is identical to what `workflowsPath` would bundle.
 */
export async function factoryWorkflows(workflowInterceptorModules = []) {
  const key = JSON.stringify(workflowInterceptorModules);
  if (!bundles.has(key)) bundles.set(key, build());
  return { workflowBundle: await bundles.get(key) };

  async function build() {
    const shared = process.env.HERDR_FACTORY_TEST_WORKFLOW_BUNDLE;
    if (shared && !workflowInterceptorModules.length) return { code: readFileSync(shared, 'utf8') };
    return bundleFactoryWorkflows(workflowInterceptorModules);
  }
}

export async function bundleFactoryWorkflows(workflowInterceptorModules = []) {
  const { bundleWorkflowCode } = await import('@temporalio/worker');
  return bundleWorkflowCode({ workflowsPath: fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url)),
    workflowInterceptorModules, logger: { log() {}, trace() {}, debug() {}, info() {}, warn() {}, error() {} } });
}

/** Use the same bundle for child workers, including the workers that must really be killed. */
export function factoryWorkflowBundleFile() {
  if (process.env.HERDR_FACTORY_TEST_WORKFLOW_BUNDLE) return process.env.HERDR_FACTORY_TEST_WORKFLOW_BUNDLE;
  bundleFile ??= factoryWorkflows().then(({ workflowBundle }) => {
    const path = join(mkdtempSync(join(tmpdir(), 'hf-workflow-bundle-')), 'workflow.js');
    writeFileSync(path, workflowBundle.code);
    return path;
  });
  return bundleFile;
}
