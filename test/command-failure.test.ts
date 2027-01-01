import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {commandFailure,commandOutput} from '../src/checks/command-failure.ts';

test('a failed command is reported with what it said on either output, without npm\'s side notes',()=>{
  // As `npm run build` fails: the compiler writes to stdout and npm to stderr.
  const built={text:'> crucible@1.8.2 build\n> tsc\n\nsrc/cli.ts(3,1): error TS2304: Cannot find name \'x\'.',
    error:'npm warn config old setting\nnpm notice New version of npm available\nnpm error code 2\nnpm error command failed'};
  assert.equal(commandFailure('The build failed.',built,{}),'The build failed.\n> crucible@1.8.2 build\n> tsc\n'+
    'src/cli.ts(3,1): error TS2304: Cannot find name \'x\'.\nnpm error code 2\nnpm error command failed');
  assert.equal(commandOutput({error:'npm warn cleanup EPERM'},{}),'npm warn cleanup EPERM','a side note is better than nothing');
  assert.equal(commandFailure('The build failed.',{text:'',error:''},{}),'The build failed.');
});

test('a long failure keeps its first error and its end',()=>{
  const lines=commandOutput({error:Array.from({length:500},(_,index)=>`line ${index+1}`).join('\n')},{}).split('\n');
  assert.deepEqual([lines[0],lines[6],lines.at(-1),lines.length],['line 1','[476 lines left out]','line 500',25]);
  assert.ok(commandOutput({error:'x'.repeat(5_000)},{}).length<700);
});

test('a failed command is reported without its credentials, also one that the cut would split',()=>{
  const token='npm_'+'a1B2c3'.repeat(6),split='y'.repeat(590)+' //registry.test/:_authToken='+token;
  const said=commandFailure('The installation failed.',{text:`GET https://app:hunter2@registry.test/x\n${split}`,
    error:`npm error 401 with ${token}\nnpm error \u001b[31mregistry-key-value\u001b[0m`},{NPM_TOKEN:'registry-key-value'});
  assert.match(said,/npm error 401 with \[credential redacted\]/);
  assert.doesNotMatch(said,/hunter2|npm_a|a1B2c3|registry-key-value|\u001b/);
});
