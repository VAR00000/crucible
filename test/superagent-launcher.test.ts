import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {copilotSessionJournal, launcherWords, runSuperagentLauncher} from '../src/superagent/superagent-launcher.ts';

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
if (mode === 'helper') {
  require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], {stdio: ['ignore', 'ignore', 'inherit'], detached: true}).unref();
  console.error('error: unknown option --bad');
  process.exit(2);
}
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
  const reasons: string[] = [];
  const wake = async (mode: string, session: string | null, event = randomUUID()) => {
    writeFileSync(join(dir, 'mode.txt'), mode);
    const sessions: string[] = [];
    reasons.length = 0;
    const result = await runSuperagentLauncher({method: 'superagent', id: randomUUID(), event, tool: 'copilot',
      launcher: {executable, args: ['--allow-all-tools'], cwd: dir, protocol: false}, session},
    {name: 'lookout', state: dir, token: 'sa_fixture'}, id => sessions.push(id), reason => reasons.push(reason));
    return {result, sessions};
  };
  const calls = () => existsSync(join(dir, 'calls.jsonl')) ?
    readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[]) : [];
  return {wake, calls, reasons};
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

test('a helper that Copilot leaves running does not hold the wake, and the reason still arrives (#1091)', {skip}, async t => {
  const f = fixture(t), started = performance.now();
  assert.deepEqual(await f.wake('helper', null), {result: 'failed', sessions: []});
  assert.ok(performance.now() - started < 5000, 'the wake waited for the helper');
  assert.deepEqual(f.reasons, ['The launcher ended with exit code 2: error: unknown option --bad.']);
});

test('what a launcher said keeps its meaning and loses every credential (#1091)', () => {
  const random = 'Ab3'.repeat(14), hex = '0123456789abcdef'.repeat(2), gone = '[credential redacted]';
  assert.ok(launcherWords('x'.repeat(290) + ' ghp_' + random).length <= 300, 'cut after the credential is gone');
  for (const [said, kept] of [
    ['x-api-key: ' + hex, 'x-api-key: ' + gone],
    ['bad call: --api-key hunter2 --model opus', `bad call: --api-key ${gone} --model opus`],
    ['bad call: --password "hunter2 horse battery" --pass hunter2', `bad call: --password ${gone} --pass ${gone}`],
    ['{"password":"hunter2 horse","user":"ann"}', `{"password":${gone},"user":"ann"}`],
    [String.raw`body "{\"api_key\":\"hunter2\",\"user\":\"ann\"}"`, String.raw`body "{\"api_key\":${gone},\"user\":\"ann\"}"`],
    ['Authorization: ApiKey hunter2 horse', 'Authorization: ' + gone],
    ['Cookie: a=b; sid=hunter2', 'Cookie: ' + gone],
    ['OPENAI_API_KEY=hunter2 pwd: hunter2', `OPENAI_API_KEY=${gone} pwd: ${gone}`],
    ['request ' + hex + ' refused', `request ${gone} refused`],
    // A value can stand beside a slash or a backslash: in JSON inside JSON, in a URL, in a path.
    [String.raw`body "{\"message\":\"Incorrect API key provided: \\\"` + hex + String.raw`\\\"\"}"`, String.raw`body "{\"message\":\"Incorrect API key provided: \\\"${gone}\\\"\"}"`],
    [String.raw`failed with ` + hex + String.raw`\nretry`, String.raw`failed with ${gone}\nretry`],
    [String.raw`failed:\n` + hex.toUpperCase(), 'failed:\\' + gone],
    ['refused wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'refused ' + gone],
    ['refused https://example.invalid/v1/' + hex, 'refused https://example.invalid/v1/' + gone],
    ['refused abc123-def456-ghi789-jkl012', 'refused ' + gone],
    [String.raw`{"error":"{\"message\":\"\\n${hex}\\nretry\"}"}`, String.raw`{"error":"{\"message\":\"\\${gone}\\nretry\"}"}`],
    [String.raw`Could not parse C:\\Users\\ann\\auth.json:\n${hex}`, String.raw`Could not parse C:\\Users\\ann\\auth.json:`+'\\'+gone],
    [String.raw`C:\agent\run.cmd,${hex} invalid`, String.raw`C:\agent\run.cmd,${gone} invalid`],
    ['spawn /opt/store/8wekyb3d8bbwe-0123456789abcdef/agent ENOENT', `spawn /opt/store/${gone}/agent ENOENT`],
    ['bad call: --cookie hunter2 --authorization Bearer hunter2', `bad call: --cookie ${gone} --authorization Bearer ${gone}`],
    ['cookies: hunter2', 'cookies: ' + gone],
  ] as const) assert.equal(launcherWords(said), kept);
  assert.doesNotMatch(launcherWords('x'.repeat(290) + ' ghp_' + random), /ghp_|Ab3/);
  // Hugging Face and GitLab tokens may hold no digit.
  assert.equal(launcherWords('could not open hf_text_generation_inference.py'), 'could not open hf_text_generation_inference.py');
  for (const prefix of ['hf_', 'hf_oauth_', 'glpat-']) assert.equal(launcherWords(`refused ${prefix}${'QwErTyUiOp'.repeat(3)}`), 'refused [credential redacted]');
  for (const plain of ['Invalid API key · Please run /login', 'OAuth token has expired. Sign in again.', "error: unexpected argument '--nope' found",
    "There's an issue with the selected model (claude-haiku-4-5-20251001).", 'No conversation found with session ID: 3f0c9c1e-1f2b-4c3d-8e9f-0a1b2c3d4e5f',
    'spawn /opt/tools-22/node-v24-linux-x64/agent ENOENT', 'Cannot find module src/superagent/v2/launcher-24',
    'Error: re-authorization required. Run codex login.', '407 Proxy-Authorization required', 'model openai/gpt-oss-120b, gpt-4o-mini-2024-07-18',
    String.raw`spawn \\files\tools\node-v24-win-x64\agent.cmd ENOENT`,
    String.raw`spawn C:\Program Files\WindowsApps\OpenAI.Codex_26.1212.3.0_x64__2p2nqsd0c76g0\app\codex.exe ENOENT`,
    String.raw`spawn C:\Program Files\Microsoft\WinGet\Packages\GitHub.Copilot_Microsoft.Winget.Source_8wekyb3d8bbwe\copilot.exe ENOENT`, String.raw`spawn C:\Apps\GitHub.Copilot_Microsoft.Winget.Source_8wekyb3d8bbwe\copilot.exe ENOENT`,
    String.raw`spawn C:\Apps\node-v24-win-x64\codex.exe ENOENT`, 'You have hit your limit · resets 5am'])
    assert.equal(launcherWords('\x1b[31m' + plain + '\x1b[0m'), plain);
});
