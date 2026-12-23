import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateIntakeReply, validInputs } from '../src/work/planning.ts';

const reply = (plan: unknown[], extra: Record<string, unknown> = {}) => ({ message: 'Plan settled.', notes: 'n', ready: true, start: false,
  brief: { outcome: 'Fix eight small things', acceptance: ['a', 'b'], dependencies: [], ...extra }, plan });
const item = (key: string, extra: Record<string, unknown> = {}) => ({ key, outcome: 'Fix ' + key, acceptance: ['Fixed ' + key], covers: [0, 1], dependencies: [], ...extra });

test('a plan dependency states its reason; listing or priority order is never a dependency', () => {
  const settled = validateIntakeReply(reply([item('core'), item('report', { dependencies: [{ key: 'core', reason: 'needs the core code' }] })]), false);
  assert.deepEqual(settled.plan!.map(entry => entry.dependencies), [[], ['core']]);
  assert.deepEqual(settled.plan![1]!.dependencyReasons, { core: 'needs the core code' });
  assert.throws(() => validateIntakeReply(reply([item('core'), item('report', { dependencies: ['core'] })]), false),
    /dependency report → core needs a reason/);
  for (const reason of ['listed after it', 'lower priority', 'run in order'])
    assert.throws(() => validateIntakeReply(reply([item('core'), item('report', { dependencies: [{ key: 'core', reason }] })]), false),
      /order is not a dependency/, reason);
  assert.ok(validateIntakeReply(reply([item('a'), item('b', { dependencies: [{ key: 'a', reason: 'edits the same files (src/feed.py)' }] })]), false));
});

test('dependency reasons name a concrete prerequisite even when they describe timing', () => {
  const accepted = [
    'Completes Article image metadata before Markdown validation and build.',
    'Reads images’ alt text after enrichment.', 'Imports the ImageProvider interface.',
    'Consumes the generated image manifest.', 'Uses the image metadata schema first.',
    'Builds on the image module.', 'Needs images code: resizeImage.',
    'Edits the same files: src/article.ts.', 'Touches src/feeds/article.ts.',
    'Calls the image API, then emits Markdown.', 'Reads the generated CSV.',
    'Includes the build artifact emitted by images.', 'Uses the dimensions and captions produced by images.',
  ];
  const refused = [
    'Runs after images', 'comes after', 'do this first', 'lower priority', 'images must finish',
    'waits for images', 'images then publish', 'because of sequencing', 'next in the list',
    'needed for the plan', 'depends on images', 'requires completion', 'uses the result',
  ];
  const check = (reason:string) => validateIntakeReply(reply([
    item('images'), item('publish', { dependencies: [{ on: 'images', reason }] }),
  ]), false);
  for (const reason of accepted) assert.deepEqual(check(reason).plan![1]!.dependencyReasons, { images: reason }, reason);
  for (const reason of refused) assert.throws(() => check(reason), /order is not a dependency/, reason);
});

test('input aliases and singleton values are normalised on both the brief and plan', () => {
  const expected = [{ input: 'Upload', accepted: 'UTF-8 CSV', otherwise: 'Reject and explain' }];
  const mixed = { input: ['Upload'], accepts: 'UTF-8 CSV', else: ['Reject and explain'] };
  assert.deepEqual(validInputs(mixed), expected);
  assert.deepEqual(validInputs([{ input: 'Upload', accepted: ['UTF-8 CSV'], otherwise: 'Reject and explain' }]), expected);
  const validated = validateIntakeReply(reply([item('upload', { outcome: 'Parse uploaded CSV', inputs: [mixed],
    team: [{ slice: 'parser', files: ['src/parser.ts'], acceptance: ['Reads CSV'] }] })], { inputs: mixed }), false);
  assert.deepEqual(validated.brief?.inputs, expected);
  assert.deepEqual(validated.plan?.[0]?.inputs, expected);
  assert.deepEqual(validated.plan?.[0]?.team, [{ key: 'parser', files: ['src/parser.ts'], acceptance: ['Reads CSV'] }]);
  assert.throws(() => validInputs([{ ...mixed, accepts: ['CSV', 'XML'] }]), /inputs needs/);
});

test('a ticket that parses or validates external input names the accepted form and what happens to everything else', () => {
  const parsing = { outcome: 'Parse the Feed feed pubDate', acceptance: ['capture_feed parses each item date', 'b'] };
  assert.throws(() => validateIntakeReply(reply([item('feed', parsing)]), false), /names no accepted input form/);
  const named = validateIntakeReply(reply([item('feed', { ...parsing,
    inputs: [{ input: 'Feed pubDate', accepted: 'RFC 1123 with a four-digit year and numeric offset, e.g. "Thu, 08 Jan 2026 16:00:00 +0100"', otherwise: 'undated: no release request, reason recorded' }] })]), false);
  assert.equal(named.plan![0]!.inputs![0]!.input, 'Feed pubDate');
  assert.throws(() => validateIntakeReply(reply([item('feed', { ...parsing, inputs: [{ input: 'Feed pubDate', accepted: 'RFC 1123' }] })]), false),
    /inputs needs/);
  // A single brief is held to the same rule.
  assert.throws(() => validateIntakeReply({ message: 'm', notes: 'n', ready: true, brief: { outcome: 'Validate the uploaded CSV', acceptance: ['Rows are validated'], dependencies: [] } }, false),
    /names no accepted input form/);
  assert.ok(validateIntakeReply(reply([item('docs', { outcome: 'Document the CLI', acceptance: ['README lists options', 'b'] })]), false), 'no input, no rule');
});

test('a ticket may carry up to three team slices with disjoint files; overlapping slices are rejected', () => {
  const team = [{ key: 'impl', files: ['src/feed.py'], acceptance: ['Fixed impl'] }, { key: 'tests', files: ['tests/test_feed.py'], acceptance: ['Fixed impl'] }];
  const settled = validateIntakeReply(reply([item('impl', { team })]), false);
  assert.deepEqual(settled.plan![0]!.team, team);
  assert.throws(() => validateIntakeReply(reply([item('impl', { team: [...team, { key: 'more', files: ['src/'], acceptance: ['x'] }] })]), false), /overlap: src\/feed\.py and src\//);
  assert.throws(() => validateIntakeReply(reply([item('impl', { team: [...team, ...['a', 'b'].map(key => ({ key, files: [key + '.md'], acceptance: ['x'] }))] })]), false), /at most 3/);
  assert.throws(() => validateIntakeReply(reply([item('impl', { team: [{ key: 'only', files: [], acceptance: ['x'] }] })]), false), /team needs/);
});

test('the plan\'s input forms and team slices reach the ticket\'s Developer and Verifier', async () => {
  const { plannedContext } = await import('../src/temporal/root-assignment.ts');
  const text = plannedContext({ inputs: [{ input: 'Feed pubDate', accepted: 'RFC 1123, four-digit year, numeric offset', otherwise: 'undated' }],
    team: [{ key: 'impl', files: ['src/feed.py'], acceptance: ['parses'] }, { key: 'tests', files: ['tests/test_feed.py'], acceptance: ['generated cases'] }] });
  assert.match(text, /Accepted input forms[\s\S]*- Feed pubDate: RFC 1123, four-digit year, numeric offset\. Otherwise: undated/);
  assert.match(text, /Team slices for this ticket: delegate each as a contribution \(assignments\) in parallel[\s\S]*- impl: files src\/feed\.py[\s\S]*- tests: files tests\/test_feed\.py/);
  assert.equal(plannedContext({}), '');
});

test('only ordering alone is rejected as a reason, and input forms are required only for external input', async () => {
  assert.ok(validateIntakeReply(reply([item('index'), item('report', { dependencies: [{ key: 'index', reason: 'Needs the price index built first' }] })]), false));
  assert.ok(validateIntakeReply(reply([item('weights', { outcome: 'Validate portfolio weights sum to one', acceptance: ['Weights that do not sum to one are rejected', 'b'] })]), false),
    'an internal invariant is not an external input');
  assert.throws(() => validateIntakeReply(reply([item('feed', { outcome: 'Parse the Feed XML feed', acceptance: ['a', 'b'] })]), false), /names no accepted input form/);
  const { planSchema: plan } = await import('../src/frontend/native-tools.ts') as any;
  const dependency = plan.items.properties.dependencies.items;
  assert.ok(JSON.stringify(dependency).includes('"reason"'), 'the native tool schema offers {key, reason} dependencies');
  assert.ok(plan.items.properties.inputs && plan.items.properties.team, 'the native tool schema offers inputs and team');
});

test('a reply retained before reasoned dependencies still reads back after activation', () => {
  const retained = reply([item('core'), item('report', { dependencies: ['core'] })]);
  assert.throws(() => validateIntakeReply(retained, false), /needs a reason/);
  const read = validateIntakeReply(retained, false, { version: 1 });
  assert.deepEqual(read.plan![1]!.dependencies, ['core']);
  assert.equal(validateIntakeReply(retained, false, { version: 1 }).validation, undefined);
  assert.equal(validateIntakeReply(reply([item('core')]), false).validation, 3, 'a reply validated now says by which rules');
  const earlier=reply([item('core'),item('report',{dependencies:['core'],dependencyReasons:{core:'wait for readiness'}})]);
  assert.doesNotThrow(()=>validateIntakeReply(earlier,false,{version:2}),'retain plans accepted under the earlier rules');
});

test('team slice paths are compared after normalisation, and a path outside the repository is refused', () => {
  const slice = (key: string, files: string[]) => ({ key, files, acceptance: ['x'] });
  assert.throws(() => validateIntakeReply(reply([item('impl', { team: [slice('a', ['src/../feed.py']), slice('b', ['feed.py'])] })]), false), /overlap/);
  assert.throws(() => validateIntakeReply(reply([item('impl', { team: [slice('a', ['src\\Feed.py']), slice('b', ['./src/feed.py'])] })]), false), /overlap/);
  assert.throws(() => validateIntakeReply(reply([item('impl', { team: [slice('a', ['../other/repo.py']), slice('b', ['feed.py'])] })]), false), /inside the repository/);
});
