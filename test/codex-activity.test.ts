import assert from 'node:assert/strict';
import {test} from 'node:test';
import {describeCodexItem} from '../src/codex-activity.ts';

test('Codex worker items read like the Claude tail',()=>{
 assert.equal(describeCodexItem({type:'commandExecution',command:'"C:\\WINDOWS\\powershell.exe" -Command \'npm test\''},false),'Running npm test');
 assert.equal(describeCodexItem({type:'fileChange',changes:[{path:'C:/w/work/src/a.ts'},{path:'C:/w/work/src/b.ts'}]},false),'Editing src/a.ts, src/b.ts');
 assert.equal(describeCodexItem({type:'agentMessage',text:'Half way.'},false),undefined,'a message counts once it is complete');
 assert.equal(describeCodexItem({type:'agentMessage',text:'Half way.'},true),'Said: Half way.');
});
