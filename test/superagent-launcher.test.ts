import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {copilotSessionJournal, runSuperagentLauncher} from '../src/superagent/superagent-launcher.ts';

// The fake Copilot CLI is a shebang script, which only a POSIX spawn runs directly. The receipt logic it exercises
// is platform-neutral; Windows waking tests cover the launcher fixture there.
const skip = process.platform === 'win32' && 'The fake Copilot CLI is a shebang script; Windows waking tests use the launcher fixture';

// A stand-in for copilot.exe that records its arguments and writes its session journal the way Copilot does.
const fakeCopilot = `#!${process.execPath}
const {appendFileSync, existsSync, mkdirSync, readFileSync} = require('node:fs');
const {join} = require('node:path');
const dir = "<dir>";
const args = process.argv.slice(2);
appendFileSync(join(dir, 'calls.jsonl'), JSON.stringify(args) + '\\n');
const at = name => args[args.indexOf(name) + 1];
const mode = readFileSync(join(dir, 'mode.txt'), 'utf8').trim();
if (mode === 'fail') process.exit(1);
const session = at('--session-id'), state = join(process.env.COPILOT_HOME, 'session-state', session);
mkdirSync(state, {recursive: true});
const journal = join(state, 'events.jsonl');
const line = event => appendFileSync(journal, JSON.stringify(event) + '\\n');
if (!existsSync(journal) || !readFileSync(journal, 'utf8')) line({type: 'session.start', data: {sessionId: session}});
if (mode !== 'silent') line({type: 'user.message', data: {content: mode === 'other' ? 'Something else.' : at('--prompt')}});
`;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hf-copilot-launcher-'));
  const home = process.env.COPILOT_HOME;
  process.env.COPILOT_HOME = join(dir, 'copilot-home');
  t.after(() => {
    if (home === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = home;
    rmSync(dir, {recursive: true, force: true});
  });
  const executable = join(dir, 'copilot');
  writeFileSync(executable, fakeCopilot.replace('"<dir>"', JSON.stringify(dir)));
  chmodSync(executable, 0o755);
  const wake = async (mode: string, session: string | null, event = randomUUID()) => {
    writeFileSync(join(dir, 'mode.txt'), mode);
    const sessions: string[] = [];
    const result = await runSuperagentLauncher({method: 'superagent', id: randomUUID(), event, tool: 'copilot',
      launcher: {executable, args: ['--allow-all-tools'], cwd: dir, protocol: false}, session},
    {name: 'lookout', state: dir, token: 'sa_fixture'}, id => sessions.push(id));
    return {result, sessions};
  };
  const calls = () => existsSync(join(dir, 'calls.jsonl')) ?
    readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[]) : [];
  return {wake, calls};
}

test('the built-in Copilot launcher opens and resumes one standing session with its workers\' flags (#780)', {skip}, async t => {
  const f = fixture(t);
  const event = randomUUID();
  const first = await f.wake('ok', null, event);
  assert.equal(first.result, 'finished');
  const [session] = first.sessions;
  assert.deepEqual(f.calls()[0], ['--allow-all-tools', '--no-ask-user', '--experimental', '--session-id', session,
    '--prompt', 'Use the crucible-superagent skill to handle watcher event '+event+'.']);
  assert.deepEqual(await f.wake('ok', session!), {result: 'finished', sessions: [session]});
  assert.equal(f.calls()[1]![4], session);
});

test('a Copilot wake counts only a turn the journal records for this run (#780)', {skip}, async t => {
  const f = fixture(t);
  const {sessions: [session]} = await f.wake('ok', null);
  // The journal already holds the session's start and earlier prompts: a resumed run that recorded nothing fails.
  assert.deepEqual(await f.wake('silent', session!), {result: 'failed', sessions: []});
  assert.deepEqual(await f.wake('other', session!), {result: 'failed', sessions: []});
  assert.deepEqual(await f.wake('fail', session!), {result: 'failed', sessions: []});
  // A standing session whose journal is gone is replaced without launching against it.
  const gone = randomUUID(), before = f.calls().length;
  const replaced = await f.wake('ok', gone);
  assert.equal(replaced.result, 'finished');
  assert.notEqual(replaced.sessions[0], gone);
  assert.equal(f.calls().length, before + 1);
  assert.equal(existsSync(copilotSessionJournal(gone, process.env)), false);
});

test('a Copilot session journal is found with any spelling of COPILOT_HOME (#780)', () => {
  const home = join(tmpdir(), 'copilot-home-fixture');
  assert.equal(copilotSessionJournal('s', {Copilot_Home: home}), join(home, 'session-state', 's', 'events.jsonl'));
});
