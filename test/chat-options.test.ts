import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {carriedOptions,chatWords,resumeArguments} from '../src/contracts/chat-options.ts';
import type {SuperagentTool} from '../src/contracts/record-types.ts';

// What a chat that Crucible opens again is started with (#1063).
const again=(tool:SuperagentTool,line:string|string[])=>{
  const carried=carriedOptions(tool,typeof line==='string'?line.split(' '):line);
  assert.ok('options' in carried,JSON.stringify(carried));
  return resumeArguments(tool,'ID',carried.options).join(' ');
};

test('a reopened chat keeps how it was started and drops which conversation it was (#1063)',()=>{
  assert.equal(again('claude','-n Nightwatch --dangerously-skip-permissions --model opus --effort high'),
    '--resume ID --dangerously-skip-permissions --model opus --effort high');
  assert.equal(again('claude','--resume OLD --fork-session --permission-mode=plan --add-dir ../a ../b --verbose'),
    '--resume ID --permission-mode=plan --add-dir ../a ../b --verbose');
  assert.equal(again('claude','-r -c --disallowedTools Bash(git:*) Edit --remote-control --chrome'),
    '--resume ID --disallowedTools Bash(git:*) Edit --remote-control --chrome');
  // The first message is not sent again, wherever it stood.
  assert.equal(again('claude',['--model','haiku','Read the plan','--ide']),'--resume ID --model haiku --ide');
  assert.equal(again('claude',['--strict-mcp-config','--','--model is broken']),'--resume ID --strict-mcp-config');
  assert.equal(again('claude',[]),'--resume ID');

  assert.equal(again('codex',['--no-daemon','-c','model_reasoning_effort="high"','-s','workspace-write','Hello']),
    'resume ID --no-daemon -c model_reasoning_effort="high" -s workspace-write');
  // Codex's own background server would run the chat's commands outside its terminal.
  assert.equal(again('codex','-a never resume OLD --last --search -i a.png b.png -m gpt'),'resume ID --no-daemon -a never --search -m gpt');

  assert.equal(again('copilot','--resume OLD --allow-all-tools --deny-tool shell(rm) write -i Hello'),
    '--experimental --resume ID --allow-all-tools --deny-tool shell(rm) write');
  assert.equal(again('copilot','--experimental --resume=OLD --model auto'),'--resume ID --experimental --model auto');
});

test('an option Crucible does not know stops the reopen instead of being dropped (#1063)',()=>{
  assert.deepEqual(carriedOptions('claude',['--model','opus','--deny-everything','x']),{unknown:'--deny-everything'});
  assert.deepEqual(carriedOptions('claude',['--worktree']),{unknown:'--worktree'});
  assert.deepEqual(carriedOptions('codex',['--ask-first=always']),{unknown:'--ask-first'});
  assert.deepEqual(carriedOptions('copilot',['-xyz']),{unknown:'-xyz'});
  // An option's value is never read as an option.
  assert.deepEqual(carriedOptions('claude',['--append-system-prompt','--worktree']),{options:['--append-system-prompt','--worktree']});
});

test('a chat CLI is read from its command line in every way it is installed (#1063)',()=>{
  assert.deepEqual(chatWords('claude',['claude','--ide']),['--ide']);
  assert.deepEqual(chatWords('claude',['C:\\Program Files\\Claude Code\\claude.exe']),[]);
  assert.deepEqual(chatWords('claude',['/opt/claude/versions/2.1.355','-c']),['-c']);
  assert.deepEqual(chatWords('copilot',['C:\\Program Files\\nodejs\\node.exe','--no-warnings','C:\\npm\\node_modules\\@github\\copilot\\npm-loader.js','--yolo']),['--yolo']);
  assert.deepEqual(chatWords('codex',['node','/npm/node_modules/@openai/codex/bin/codex.js','resume','x']),['resume','x']);
  assert.equal(chatWords('claude',['node','/work/script.js']),undefined);
  assert.equal(chatWords('claude',['codex','--yolo']),undefined,'another chat CLI');
  // Codex chats without --no-daemon share this process, so its options are not the chat's.
  assert.equal(chatWords('codex',['codex','app-server','--listen','unix']),undefined);
  // Node replaces a Linux process's command line when it sets a title, so the options are gone.
  assert.equal(chatWords('claude',['claude','','','']),undefined);
});
