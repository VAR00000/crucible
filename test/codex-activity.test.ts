import assert from 'node:assert/strict';
import {test} from 'node:test';
import {describeCodexItem} from '../src/agents/codex-activity.ts';

test('Codex worker items read like the Claude tail',()=>{
 assert.equal(describeCodexItem({type:'commandExecution',command:'"C:\\WINDOWS\\powershell.exe" -Command \'npm test\''},false),'Running tests');
 assert.equal(describeCodexItem({type:'fileChange',changes:[{path:'C:/w/work/src/a.ts'},{path:'C:/w/work/src/b.ts'}]},false),'Editing src/a.ts, src/b.ts');
 assert.equal(describeCodexItem({type:'agentMessage',text:'Half way.'},false),undefined,'a message counts once it is complete');
 assert.equal(describeCodexItem({type:'agentMessage',text:'Half way.'},true),'Said: Half way.');
});

test('684 a shell command reads as its kind of work, with the command as run kept for the details',async()=>{
  const {describeCommand,rawCommand}=await import('../src/platform/command-description.ts');
  const cases:[string,string][]=[
    ['npm test -- test/a.test.ts','Running tests'],
    ['cd "D:/trees/id/work" && node --test test/a.test.ts','Running tests'],
    ['pytest -q tests/test_api.py','Running tests'],
    ['cargo test --all','Running tests'],
    ['git -C /w/work status --short','Git status'],
    ['git diff --stat','Git diff'],
    ['cat D:\\trees\\id\\work\\src\\store.ts','Reading src/store.ts'],
    ["sed -n '1,80p' /srv/trees/id/work/src/a.ts",'Reading src/a.ts'],
    ['Get-Content -Raw "C:/w/work/README.md"','Reading README.md'],
    ['ls -la /srv/trees/id/work/src','Listing src'],
    ['rg -n "roleResult" src','Searching the code'],
    ['grep -rn foo . | head','Searching the code'],
    ['npm run build','Building'],
    ['npx tsc --noEmit','Checking the build'],
    ['python scripts/migrate.py','Running a command'],
    // Windows forms and writes (#684 review).
    ['npm.cmd test','Running tests'],
    ['git.exe status','Git status'],
    ['git --no-pager diff','Git diff'],
    ['.\\gradlew test','Running tests'],
    ['./gradlew test','Running tests'],
    ['make test','Running tests'],
    ['gci src','Listing src'],
    ["cat > src/new.ts <<'EOF'",'Running a command'],
    ['type nul > a.txt','Running a command'],
    ['Get-Content a.txt | Set-Content b.txt','Reading a.txt'],
    ['echo hi | Out-File notes.txt','Running a command'],
    ['grep -c foo src/a.ts 2>&1','Searching the code'],
  ];
  for(const [command,words] of cases)assert.equal(describeCommand(command),words,command);
  for(const [command,words] of [['git status','Git status'],['git -C repo -c a=b --no-pager Diff --stat','Git diff'],['git\t-c\tx\tLog','Git log'],['git -c x','Running a command']] as const)
    assert.equal(describeCommand(command),words,command);
  // Exponential backtracking on repeated options (CodeQL): a long adversarial line is described at once.
  const hostile='git\t'+'-c\t!\t'.repeat(20000);
  const started=Date.now();
  assert.equal(describeCommand(hostile+'!'),'Running a command');
  assert.equal(describeCommand(hostile+'push'),'Git push');
  assert.ok(Date.now()-started<2000,'the git option scan is linear');
  const wrapped='"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'Get-Content src/a.ts\'';
  assert.equal(describeCommand(wrapped),'Reading src/a.ts');
  assert.equal(rawCommand(wrapped),'Get-Content src/a.ts');
  const pwsh='"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -NonInteractive -Command \'npm.cmd run build\'';
  assert.deepEqual([describeCommand(pwsh),rawCommand(pwsh)],['Building','npm.cmd run build']);
  const bash="/bin/bash -lc 'git log --oneline -5'";
  assert.deepEqual([describeCommand(bash),rawCommand(bash)],['Git log','git log --oneline -5']);
});
