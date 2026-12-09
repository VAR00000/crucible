#!/usr/bin/env node
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {formatCaseBlock} from '../../src/closed-cases.ts';
import {guardDenials} from '../../src/mvp-guard-denial.ts';
import {testModel} from '../../src/test-model.ts';
import {digest, identifier, options, readJson} from './shared.mjs';

const usage = 'Usage: node scripts/eval/run.mjs --checkout <path> --state <path> --address <address> --namespace <namespace> --repo <local-testbed> --tickets <catalog.json> --output <results.json> --guard <policy.json>';
const execute = promisify(execFile);
const observer = fileURLToPath(new URL('./observe.mjs', import.meta.url));
const terminal = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'TERMINATED', 'TIMED_OUT', 'DELIVERY_START_ENDED']);
const text = value => typeof value === 'string' && !!value.trim();
const within = (root, path) => {
  const child = relative(root, path);
  return !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep);
};
const cliId = /^[a-z0-9][a-z0-9-]*$/i;

function loadCatalog(path) {
  const {checks, tickets} = readJson(path);
  if (!Array.isArray(checks) || !checks.length || checks.some(check =>
    (check.kind !== undefined && check.kind !== 'test') || !text(check.name) || !text(check.executable) ||
    !Array.isArray(check.args) || check.args.some(arg => typeof arg !== 'string'))) throw Error('Invalid local eval checks');
  const ids = new Set();
  if (!Array.isArray(tickets) || !tickets.length) throw Error('The eval catalog requires tickets');
  return {checks, tickets: tickets.map(ticket => {
    const {id, seed, request, cases, flow, timeoutSeconds, expectedOwnerQuestions, answers} = ticket;
    if (typeof id !== 'string' || !identifier.test(id) || ids.has(id) || !text(seed) || !text(request) ||
        !Array.isArray(cases) || !cases.length || !cases.every(text) || !['submit', 'intake'].includes(flow) ||
        !Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 86_400 ||
        (expectedOwnerQuestions !== undefined && (!Number.isSafeInteger(expectedOwnerQuestions) || expectedOwnerQuestions < 0))) {
      throw Error('Invalid or duplicate eval ticket');
    }
    ids.add(id);
    const directory = dirname(path);
    const file = answers === undefined ? undefined : resolve(directory, answers);
    if (file && !within(directory, file)) throw Error('Answer files must be inside the catalog directory');
    const script = file && existsSync(file) ? readJson(file) : [];
    if (!Array.isArray(script) || script.some(answer => !['planning', 'decision', 'replan', 'recheck'].includes(answer.kind) ||
        (answer.kind !== 'recheck' && !text(answer.text)) ||
        (answer.match !== undefined && !text(answer.match)))) throw Error('Invalid scripted owner answers');
    return {id, seed, request, cases, flow, timeoutSeconds, expectedOwnerQuestions, script};
  })};
}

function countInvocationDenials(state, intakes) {
  const counts = {guardRefusals: 0, guardObservations: 0, launcherRefusals: 0};
  const visit = directory => {
    if (!lstatSync(directory, {throwIfNoEntry: false})?.isDirectory()) return;
    if (existsSync(join(directory, 'mvp-guard'))) {
      for (const row of guardDenials(directory)) {
        counts[row.observed === true ? 'guardObservations' : 'guardRefusals']++;
      }
    }
    const stderr = join(directory, 'stderr.log');
    if (lstatSync(stderr, {throwIfNoEntry: false})?.isFile()) {
      const log = readFileSync(stderr, 'utf8');
      counts.launcherRefusals += log.match(/^Guarded public Codex test launch rejected: /gm)?.length ?? 0;
    }
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      if (entry.isDirectory() && entry.name !== 'mvp-guard') visit(join(directory, entry.name));
    }
  };
  for (const id of intakes) visit(join(state, 'native', id));
  return counts;
}

function spend(value, status) {
  if (!Number.isFinite(value) || value < 0) return 'unknown';
  if (status === 'complete') return value;
  return status === 'partly unknown' ? {known: value, incomplete: true} : 'unknown';
}

function observationCounts(events) {
  let reviews = 0, verifier = 0, gates = 0, reviewing = false;
  for (const {stage} of events) {
    if (stage === 'Verifying' && !reviewing) {
      reviews++;
      reviewing = true;
    }
    if (stage === 'GateRejected') gates++;
    if (stage === 'Rejected' && reviewing) verifier++;
    if (['Verified', 'Rejected', 'Unavailable', 'Working', 'GateRejected'].includes(stage)) reviewing = false;
  }
  return {reviews, gates, verifier};
}

async function readObservation(env, checkout, state, id, operation, timeout, decision) {
  const args = [observer, checkout, state, id, operation];
  if (decision) args.push(decision.outcome, decision.hold, decision.answer);
  const {stdout} = await execute(process.execPath, args,
    {env, cwd: checkout, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024});
  return JSON.parse(stdout);
}

async function runTicket({ticket, checkout, state, env, cli, pollMs, observe, prepare}) {
  const directory = join(state, 'eval-tickets', ticket.id);
  const project = join(directory, 'crucible.json'), repo = join(directory, 'repo');
  const message = join(directory, 'request.txt');
  const row = {id: ticket.id, seed: ticket.commit, status: 'error', delivered: false, reviewRounds: 0, gateRejections: 0,
    verifierRejections: 0, tokens: 'unknown', costUsd: 'unknown', wallMs: 0, ownerQuestions: 0,
    ...(ticket.expectedOwnerQuestions === undefined ? {} : {expectedOwnerQuestions: ticket.expectedOwnerQuestions})};
  const owned = new Set(), dispatched = new Set(), ended = new Set(), usage = new Map(), progress = new Map(), settled = new Map();
  const seenQuestions = new Set(), scripts = [...ticket.script];
  let uncertain = false, phase = 'configuration', intake, stopConfirmed = true;
  const config = await cli(repo, ['config', project, '--json'], 30_000);
  const roles = config.roles;
  for (const role of ['orchestrator', 'developer', 'verifier', 'triage', 'rulingReview']) {
    const binding = roles?.[role];
    if (typeof binding === 'string' && ['triage', 'rulingReview'].includes(role) && binding.startsWith('falls back to ')) continue;
    if (!binding || binding.cli !== 'codex' || binding.model !== testModel.modelId || binding.reasoning !== testModel.reasoningEffort) {
      throw Error(`Eval requires explicit guarded Codex ${testModel.modelId}/${testModel.reasoningEffort} roles`);
    }
  }
  await prepare?.(env, repo);
  const start = performance.now(), limit = start + ticket.timeoutSeconds * 1000;
  const remaining = () => {
    const time = Math.ceil(limit - performance.now());
    if (time <= 0) throw Error('deadline');
    return time;
  };
  const retain = id => {
    if (typeof id !== 'string' || !cliId.test(id)) throw Error('The CLI returned an invalid intake ID');
    intake = id;
    owned.add(id);
  };
  const invoke = async (args, operation) => {
    phase = args[0];
    const timeout = remaining();
    if (operation) uncertain = true;
    const value = await cli(repo, args, timeout);
    if (operation) uncertain = false;
    return value;
  };
  const replyTo = (kind, question, key, choices) => {
    if (seenQuestions.has(key)) return;
    seenQuestions.add(key);
    row.ownerQuestions++;
    const index = scripts.findIndex(answer => answer.kind === kind &&
      (!answer.match || question.toLowerCase().includes(answer.match.toLowerCase())) &&
      (!choices || choices.some(choice => choice.id === answer.text.trim())));
    if (index === -1) {
      row.status = 'needs owner';
      return;
    }
    const [answer] = scripts.splice(index, 1);
    return answer;
  };
  const replyToHold = (hold, key, choices) => replyTo(hold.kind, hold.ask?.question ?? hold.reason, key, choices);
  const ownerFile = answer => {
    const file = join(directory, 'answer-' + row.ownerQuestions + '.txt');
    writeFileSync(file, answer.text, {flag: 'wx'});
    return file;
  };
  const receive = report => {
    if (report.spend) usage.set(intake, report.spend);
    for (const child of [...report.progress ?? [], ...report.integrationProgress ?? []]) {
      const key = intake + '/' + child.runId;
      if (child.executionStatus === 'COMPLETED') {
        settled.set(key, observationCounts(child.events));
      } else {
        const events = progress.get(key) ?? new Map();
        for (const event of child.events) events.set(event.sequence, event);
        progress.set(key, events);
      }
    }
    if (report.progressUnavailable) row.evidenceIncomplete = true;
  };
  const plan = async reply => {
    while (true) {
      retain(reply.id);
      if (reply.started) dispatched.add(intake);
      const last = reply.messages?.at(-1);
      const question = reply.caseHold?.question ?? (last?.role === 'assistant' && last.ownerPending !== false &&
        (last.ownerPending || /\?(?:[\s*`"')\]]|$)/.test(last.content)) ? last.content : undefined);
      if (question) {
        const answer = replyTo('planning', question, intake + '/' + reply.revision);
        if (!answer || reply.caseHold?.exhausted) {
          row.status = 'needs owner';
          return;
        }
        reply = await invoke(['intake', project, ownerFile(answer), intake, '--json'], true);
      } else {
        if (!reply.ready && !reply.started) throw Error('Planning stopped without a question or ready brief');
        if (!reply.started) {
          dispatched.add(intake);
          await invoke(['delegate', intake, String(reply.revision)], true);
        }
        return;
      }
    }
  };
  const deliveries = new Map();
  try {
    if (ticket.flow === 'submit') {
      const result = await invoke(['submit', project, message], true);
      retain(result.intake);
      dispatched.add(intake);
    } else {
      await plan(await invoke(['intake', project, message, '--json'], true));
    }
    // A planning reply can create a linked intake. Follow both runs before calling the eval ticket delivered.
    for (const id of dispatched) {
      intake = id;
      poll: while (row.status !== 'needs owner') {
        const status = await invoke(['status', '--intake', intake, '--json']);
        const goalEnded = terminal.has(status.status);
        if (goalEnded) ended.add(intake);
        const cost = status.cost?.goals?.find(goal => goal.goal === intake)?.spend;
        // Empty ledgers render a complete zero in status. The observer checks that any records exist.
        if (cost && (cost.tokens > 0 || cost.usd > 0 || cost.usageStatus !== 'complete')) usage.set(intake, cost);
        if (goalEnded) {
          const aggregate = status.aggregate;
          deliveries.set(intake, status.status === 'COMPLETED' && !!status.outcomeReceipts?.length &&
            status.outcomeReceipts.every(receipt => receipt.status === 'Delivered') && (!aggregate || aggregate.pass === true));
          if (typeof aggregate?.pass === 'boolean' && !('finding' in aggregate)) {
            row.reviewRounds++;
            if (!aggregate.pass) row.verifierRejections++;
          }
        }
        let report;
        if (status.runId || status.status === 'RUNNING' || status.status === 'COMPLETED') {
          try {
            report = await observe(env, checkout, state, intake, 'goal', remaining());
          } catch {
            row.evidenceIncomplete = true;
          }
        }
        if (report) {
          receive(report);
          const planningKey = id + '/continuation';
          if (report.planningQuestion && !seenQuestions.has(planningKey)) {
            const answer = replyTo('planning', report.planningQuestion, planningKey);
            if (answer) {
              await plan(await invoke(['intake', project, ownerFile(answer), id, '--json'], true));
              intake = id;
            }
          }
          if (!goalEnded) {
            for (const [outcome, hold] of Object.entries(report.ticketHolds ?? {})) {
              const answer = replyToHold(hold,
                id + '/ticket/' + outcome + '/' + hold.id, hold.ask?.suggestions ?? []);
              if (row.status === 'needs owner') break poll;
              if (!answer) continue;
              phase = 'answer-ticket';
              await observe(env, checkout, state, id, phase, remaining(), {outcome, hold: hold.id, answer: answer.text.trim()});
            }
            const holds = [...report.progress ?? [], ...report.integrationProgress ?? []].flatMap(child => child.needs ? [{
              ...child.needs, outcome: child.key, revision: child.controlRevision, runId: child.runId,
              id: child.needs.id ?? child.events.at(-1)?.sequence ?? child.needs.reason,
            }] : []);
            if (report.aggregateHold) holds.push({...report.aggregateHold, kind: 'recheck', id: report.aggregateHold.id ?? 'final-review'});
            for (const hold of holds) {
              const key = hold.outcome ? id + '/outcome/' + hold.outcome + '/' + hold.runId + '/' + hold.id : id + '/review/' + hold.id;
              const answer = replyToHold(hold, key);
              if (row.status === 'needs owner') break poll;
              if (!answer) continue;
              const target = hold.outcome ? [hold.outcome] : [];
              if (hold.kind === 'recheck') await invoke(['recheck', '--intake', id, ...target]);
              else {
                if (!Number.isSafeInteger(hold.revision)) throw Error('Missing control revision');
                await invoke(['amend', '--intake', id, String(hold.revision), randomUUID(), ownerFile(answer), ...target]);
              }
            }
          }
        }
        if (goalEnded || row.status === 'needs owner') break;
        if (!['RUNNING', 'START_NOT_ISSUED', 'START_UNACKNOWLEDGED', 'UNAVAILABLE'].includes(status.status)) {
          throw Error('Unrecognized goal status');
        }
        await delay(Math.min(pollMs, remaining()));
      }
      if (row.status === 'needs owner') break;
    }
    if (row.status !== 'needs owner') {
      row.delivered = dispatched.size > 0 && [...dispatched].every(id => deliveries.get(id) === true);
      row.status = row.delivered ? 'delivered' : 'ended';
    }
  } catch (error) {
    if (error.killed || performance.now() >= limit) row.status = 'timed out';
    else {
      row.status = 'error';
      row.failedPhase = phase;
      console.error(ticket.id + ': ' + (error.stderr?.trim() || error.message));
    }
  }
  row.wallMs = Math.round(performance.now() - start);
  const cleanupLimit = performance.now() + 30_000;
  const cleanupCli = args => cli(repo, args, Math.max(1, Math.ceil(cleanupLimit - performance.now())));
  try {
    if (uncertain) {
      const recovered = await observe(env, checkout, state, ticket.id, 'recover', 5_000);
      for (const id of recovered.intakes ?? []) retain(id);
      if (!owned.size && recovered.intakes === undefined) throw Error('Could not establish retained admission');
    }
    for (const id of owned) {
      if (!ended.has(id) && (dispatched.has(id) || uncertain)) {
        let status = await cleanupCli(['status', '--intake', id, '--json']).catch(() => undefined);
        if (status?.workflowType === 'intakeTurnWorkflow' && terminal.has(status.status)) {
          const planning = await observe(env, checkout, state, id, 'planning', 5_000);
          if (planning.pendingPlanning) throw Error('Planning is still pending');
        }
        if (!terminal.has(status?.status)) {
          if (status || dispatched.has(id)) {
            await cleanupCli(['cancel', '--intake', id]);
            do {
              status = await cleanupCli(['status', '--intake', id, '--json']);
              if (!terminal.has(status.status)) await delay(Math.min(1000, pollMs));
            } while (!terminal.has(status.status) && performance.now() < cleanupLimit);
            if (!terminal.has(status.status) || status.unconfirmedVerifierStop) throw Error('Cancellation not confirmed');
          } else {
            const planning = await observe(env, checkout, state, id, 'planning', 5_000);
            if (planning.pendingPlanning) throw Error('Planning is still pending');
          }
        }
      }
      if (!ended.has(id) || !usage.has(id)) {
        const saved = await observe(env, checkout, state, id, 'planning', 5_000).catch(() => ({}));
        if (saved.spend) usage.set(id, saved.spend);
      }
    }
  } catch {
    stopConfirmed = false;
    row.stopUnconfirmed = true;
  }
  for (const key of new Set([...settled.keys(), ...progress.keys()])) {
    const live = [...progress.get(key)?.values() ?? []].sort((a, b) => a.sequence - b.sequence);
    if (!settled.has(key) && live.some((event, index) => event.sequence !== index + 1)) row.evidenceIncomplete = true;
    const polled = observationCounts(live), final = settled.get(key) ?? polled;
    row.reviewRounds += Math.max(final.reviews, polled.reviews);
    row.gateRejections += Math.max(final.gates, polled.gates);
    row.verifierRejections += Math.max(final.verifier, polled.verifier);
  }
  for (const [field, value, status] of [['tokens', 'tokens', 'usageStatus'], ['costUsd', 'usd', 'costStatus']]) {
    const samples = [...owned].map(id => spend(usage.get(id)?.[value], usage.get(id)?.[status]));
    const known = samples.filter(sample => sample !== 'unknown');
    if (known.length) {
      const total = known.reduce((sum, sample) => sum + (typeof sample === 'number' ? sample : sample.known), 0);
      row[field] = known.length !== samples.length || known.some(sample => typeof sample !== 'number') ?
        {known: total, incomplete: true} : total;
    }
  }
  Object.assign(row, countInvocationDenials(state, owned));
  return {row, stopConfirmed};
}

export async function runEvaluation(input, observe = readObservation, prepare) {
  const checkout = realpathSync(input.checkout), source = realpathSync(input.repo), state = realpathSync(input.state);
  const output = resolve(input.output), catalog = loadCatalog(realpathSync(input.tickets));
  const launcher = join(checkout, 'scripts', 'crucible.mjs'), config = join(state, 'config.json');
  if ([checkout, source].some(root => within(root, state) || within(state, root)) || within(checkout, output) || within(source, output) ||
      existsSync(join(checkout, '.factory', 'installation.json')) || existsSync(join(state, 'factory.sqlite')) ||
      !lstatSync(config, {throwIfNoEntry: false})?.isFile() || !existsSync(launcher)) {
    throw Error('Use separate checkouts without installation records and a fresh eval state containing config.json');
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(?:GIT_|CRUCIBLE_(?:STATE|DEFAULT_STATE|CONFIG|DASHBOARD_STATE|TEST_MACHINE_LEASE_DIRECTORY)$|(?:LOCAL)?APPDATA$|HERDR_FACTORY_(?:STATE|DASHBOARD)$|HERDR_TEMPORAL_(?:ADDRESS|NAMESPACE)$)/i.test(name)));
  const app = join(state, 'appdata');
  Object.assign(env, {LOCALAPPDATA: app, APPDATA: join(app, 'roaming'), CRUCIBLE_CONFIG: config, CRUCIBLE_STATE: state, CRUCIBLE_DEFAULT_STATE: state,
    CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY: join(state, 'machine-leases'), HERDR_FACTORY_DASHBOARD: 'off',
    HERDR_TEMPORAL_ADDRESS: input.address, HERDR_TEMPORAL_NAMESPACE: input.namespace,
    GIT_CONFIG_GLOBAL: join(state, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file'});
  const git = async (cwd, ...args) => (await execute('git', ['--no-replace-objects', '-C', cwd, ...args],
    {env, windowsHide: true, timeout: 60_000})).stdout.trim();
  const cli = async (cwd, args, timeout) => JSON.parse((await execute(process.execPath, [launcher, ...args, '--state', state],
    {cwd, env, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024})).stdout);
  const checkoutCommit = await git(checkout, 'rev-parse', 'HEAD');
  const changes = await git(checkout, 'status', '--porcelain', '--untracked-files=no');
  if (changes) throw Error('The Crucible version must have clean tracked files');
  for (const ticket of catalog.tickets) ticket.commit = await git(source, 'rev-parse', '--verify', '--end-of-options', ticket.seed + '^{commit}');
  const report = {version: 1, checkoutCommit, inputs: digest({catalog, config: readJson(config),
    readGuard: env.CRUCIBLE_READ_GUARD ?? 'observe', provider: input.provider}), complete: false, tickets: []};
  mkdirSync(join(state, 'eval-tickets'));
  mkdirSync(env.APPDATA, {recursive: true});
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
  const save = () => {
    const staging = output + '.' + randomUUID() + '.tmp';
    writeFileSync(staging, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
    renameSync(staging, output);
  };
  for (const ticket of catalog.tickets) {
    const directory = join(state, 'eval-tickets', ticket.id), repo = join(directory, 'repo');
    mkdirSync(repo, {recursive: true});
    await git(repo, 'init', '--template=', '--initial-branch=eval');
    await git(repo, 'fetch', '--no-tags', '--no-recurse-submodules', '--', source, ticket.commit);
    await git(repo, 'checkout', '-b', 'eval', ticket.commit);
    await git(repo, 'config', 'user.name', 'Eval Fixture');
    await git(repo, 'config', 'user.email', 'fixture@example.invalid');
    writeFileSync(join(directory, 'crucible.json'), JSON.stringify({id: ticket.id, repo: 'repo', target: 'eval',
      checks: catalog.checks, codebaseMemory: false}));
    writeFileSync(join(directory, 'request.txt'), ticket.flow === 'submit' ?
      JSON.stringify({outcome: ticket.request, acceptance: [...ticket.cases,
        formatCaseBlock(ticket.cases.map((text, index) => ({id: 'case-' + (index + 1), text})))]}) : ticket.request);
    const {row, stopConfirmed} = await runTicket({ticket, checkout, state, env, cli, pollMs: input.pollMs ?? 2000, observe, prepare});
    report.tickets.push(row);
    save();
    if (!stopConfirmed) throw Error('Could not confirm the stopped ticket. Results saved as incomplete.');
  }
  report.complete = true;
  save();
  return report;
}

async function main(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  let input;
  try {
    input = options(args, ['checkout', 'state', 'address', 'namespace', 'repo', 'tickets', 'output', 'guard']);
  } catch (error) {
    console.error(usage);
    throw error;
  }
  if (process.platform !== 'win32') throw Error('Live Crucible eval requires native Windows');
  const {findCliExecutable} = await import('../../src/cli-runtime.ts');
  const {assertGuardedPublicCodex} = await import('../../test/live/codex-public-policy.ts');
  const {nativeTestPolicyArgs, probeNativeTestPolicy} = await import('../../test/live/codex-test-policy.ts');
  const {guarded} = readJson(input.guard);
  if (!guarded || guarded.validator || !guarded.catalog?.path) throw Error('A qualified public Codex guard is required');
  assertGuardedPublicCodex(guarded);
  if (realpathSync(guarded.command.executable) !== realpathSync(findCliExecutable('codex'))) {
    throw Error('The shell must resolve Codex to the qualified eval guard');
  }
  if (!process.env.CODEX_HOME || !within(realpathSync(input.state), realpathSync(process.env.CODEX_HOME))) {
    throw Error('CODEX_HOME must select a private profile inside the eval state');
  }
  input.provider = {
    binary: guarded.native.sha256,
    catalog: guarded.catalog.sha256,
    settings: digest(readFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'utf8')),
  };
  const report = await runEvaluation(input, readObservation, async (env, cwd) => {
    assertGuardedPublicCodex(guarded);
    await probeNativeTestPolicy(cwd, {executable: guarded.command.executable, args: nativeTestPolicyArgs(guarded.catalog.path)},
      guarded.catalog.path, false, env);
  });
  assertGuardedPublicCodex(guarded);
  console.log('Recorded ' + report.tickets.length + ' eval tickets.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
