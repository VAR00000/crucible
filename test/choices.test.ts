import assert from 'node:assert/strict';
import test from 'node:test';
import {chosenForYou,joinChoices,readChoices} from '../src/contracts/choices.ts';
import {validateIntakeReply} from '../src/work/planning.ts';

test('a malformed choice is left out and never fails the work, and a result without the list stays without one',()=>{
  assert.equal(readChoices(undefined),undefined);
  assert.equal(readChoices('CSV'),undefined);
  assert.deepEqual(readChoices([null,7,{},{chose:' '},{chose:'Saved as\n CSV\u202e',rejected:3,undo:'never'}]),[{chose:'Saved as CSV',undo:'easy'}]);
  assert.equal(readChoices([{chose:'x'.repeat(900)}])![0]!.chose.length,401);
  assert.equal(readChoices(Array.from({length:50},(_,index)=>({chose:'choice '+index})))!.length,20);
});

test('one list for the owner: hard to undo first, and the same choice once',()=>{
  const plan=[{chose:'Names are sorted.',rejected:'File order',undo:'easy' as const},{chose:'Empty rows are skipped',undo:'easy' as const}];
  const developer=[{chose:'names are sorted',undo:'hard' as const}];
  const expected=[{...plan[0]!,undo:'hard'},plan[1]];
  assert.deepEqual(joinChoices(plan,developer),expected);
  assert.deepEqual(chosenForYou({choices:plan},[{},{settlement:{choices:developer}}]),expected);
  assert.deepEqual(chosenForYou({},[{}]),[]);
  assert.equal(joinChoices([{chose:'The offset is -1',undo:'easy'},{chose:'The offset is 1',undo:'easy'},{chose:'Separator: ;',undo:'easy'},{chose:'Separator: ,',undo:'easy'}]).length,4,'a sign is a difference');
});

test('planning hands on its choices, and a reply that leaves them out does not clear the earlier ones',()=>{
  const reply={message:'Starting.',notes:'n',ready:true,start:true,brief:{outcome:'Export',acceptance:['Exported'],dependencies:[]}};
  assert.deepEqual(validateIntakeReply({...reply,choices:[{chose:'CSV',rejected:'JSON',undo:'hard'}]},false).choices,[{chose:'CSV',rejected:'JSON',undo:'hard'}]);
  assert.equal(Object.hasOwn(validateIntakeReply(reply,false),'choices'),false);
  assert.deepEqual(validateIntakeReply({...reply,choices:[]},false).choices,[]);
});
