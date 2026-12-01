import { execFile, spawn } from 'node:child_process';
import { closeSync, cpSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { Connection, isGrpcDeadlineError, isGrpcServiceError } from '@temporalio/client';
import { localTemporalDeployment } from '../../../deploy/temporal/compose-service.mjs';
import { probeTemporalStartup } from '../worker-readiness.ts';
import { temporalFixtureCli } from '../../../src/temporal-fixture-path.ts';
import { checkEnvironment, checkInputFiles } from '../../../src/check-environment.ts';
import { failedCheckOutput } from '../../../src/check-output.ts';
import { Context } from '@temporalio/activity';

const execute = promisify(execFile);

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
    const processResult=execute(spec.executable,spec.args,options);
    writeFileSync(join(spec.directory,'started.json'),JSON.stringify({id:spec.id,startedAt:new Date().toISOString(),
      ...(spec.checkAdmission?{checkEnvironment:checkEnvironment()}:{})}));
    processResult.child.stdin?.end(spec.stdin);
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
  for (const path of ['src', 'experiments/temporal', 'package.json'])
    cpSync(join(installer, path), join(runtime, path), { recursive: true });
  symlinkSync(join(installer, 'node_modules'), join(runtime, 'node_modules'), 'junction');
  mkdirSync(join(runtime, 'scripts'));
  // Both the Temporal Activities and Core-created wrappers must use the private slot.
  // Preserve the native admission and per-invocation Job Object logic.
  const scope = crypto.randomUUID();
  const source = readFileSync(join(installer, 'scripts', 'windows-job.cs'), 'utf8');
  writeFileSync(join(runtime, 'scripts', 'windows-job.cs'), source.replace(
    /herdr-factory-(?:bridged-)?verification(?:-gate)?-v1/g, name => `${name}-${scope}`));
  const { HerdrAdapter } = await import(pathToFileURL(join(runtime, 'src', 'herdr.ts')).href);
  const activities = await import(pathToFileURL(join(runtime, 'experiments', 'temporal', 'activities.mjs')).href);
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

async function freePort() {
  const socket = createServer();
  await new Promise((done, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', done);
  });
  const port = socket.address().port;
  await new Promise(done => socket.close(done));
  return port;
}

export async function service(root, { port, readinessTimeoutMs = 35_000 } = {}) {
  const verifyListener = port !== undefined && process.platform === 'win32';
  port ??= await freePort();
  const path = join(root, 'temporal-service.log');
  const executable = temporalFixtureCli(fileURLToPath(new URL('../../../', import.meta.url)), process.cwd());
  const logfile = openSync(path, 'a');
  const offset = fstatSync(logfile).size;
  let child;
  try {
    child = spawn(executable, ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port),
      '--headless', '--db-filename', join(root, 'temporal.sqlite')],
    { windowsHide: true, stdio: ['ignore', logfile, logfile] });
  } finally { closeSync(logfile); }

  let spawnError;
  child.once('error', error => { spawnError = error; });
  const closed = new Promise(done => child.once('close', (code, signal) => done({ code, signal })));
  const stop = async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  };
  const address = `127.0.0.1:${port}`;
  // One client owns the readiness wait and can be closed on either failure path.
  // Recorded team histories can exceed the normal 4 MiB response cap.
  const connection = Connection.lazy({ address, connectTimeout: readinessTimeoutMs,
    channelArgs: { 'grpc.enable_http_proxy': 0, 'grpc.max_receive_message_length': -1 } });
  const deadline = Date.now() + readinessTimeoutMs;
  const ready = async () => {
    await connection.ensureConnected();
    // Temporal can accept a connection before its default namespace serves workflows.
    while (true) {
      try {
        await connection.withDeadline(deadline, () =>
          connection.workflowService.listWorkflowExecutions({ namespace: 'default', pageSize: 1 }));
        break;
      } catch (error) {
        if (!isGrpcServiceError(error) || error.code !== 5 || Date.now() >= deadline) throw error;
        await delay(200);
      }
    }
    await probeTemporalStartup(connection, 'default');
  };
  try {
    await Promise.race([
      ready(),
      closed.then(({ code, signal }) => {
        throw spawnError ?? new Error(`Temporal service exited with ${code ?? signal}`);
      }),
    ]);
    if (verifyListener) {
      const { stdout } = await execute('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 5_000 });
      const owned = stdout.split(/\r?\n/).some(row => {
        const [protocol, local, remote, , pid] = row.trim().split(/\s+/);
        return protocol === 'TCP' && local === address && remote === '0.0.0.0:0' && Number(pid) === child.pid;
      });
      if (!owned) throw new Error(`Temporal listener at ${address} does not belong to fixture process ${child.pid}`);
    }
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
    ensureReady:deployment.ensureReady,
    async start(){
      const address=await deployment.ensureReady();
      const connection=await Connection.connect({address,connectTimeout:5_000,
        channelArgs:{'grpc.enable_http_proxy':0}});
      if(fixedPort){
        try{
          const observed=await connection.withDeadline(Date.now()+5_000,()=>connection.workflowService.describeNamespace({namespace:'default'}));
          const id=observed.namespaceInfo?.id;
          if(!id||(namespaceId&&namespaceId!==id)||(lastAddress&&lastAddress!==address)){
            throw Error('Forwarded endpoint does not match the retained Compose namespace');
          }
          namespaceId=id;
          lastAddress=address;
        }catch(error){await connection.close();throw error;}
      }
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

let bundled;
/**
 * Worker options for the factory workflows, bundled once per test process: bundling takes seconds and every
 * Worker in a file otherwise repeats it. The code is identical to what `workflowsPath` would bundle.
 */
export async function factoryWorkflows() {
  const { bundleWorkflowCode } = await import('@temporalio/worker');
  bundled ??= bundleWorkflowCode({ workflowsPath: fileURLToPath(new URL('../workflows.ts', import.meta.url)), logger: { log() {}, trace() {}, debug() {}, info() {}, warn() {}, error() {} } });
  return { workflowBundle: await bundled };
}
