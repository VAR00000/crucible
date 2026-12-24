import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {measureDeveloperContext} from '../scripts/developer-context-size.mjs';

// Fixed Developer context for a one-file goal (#913). Raise the ceiling only with a measured reason: see "Developer context budget" in the development docs.
const ceilingChars=27_500;

const measured=measureDeveloperContext();

test('the Developer fixed context for a one-file goal stays under its ceiling',async()=>{
  const {parts,total}=await measured;
  const detail=Object.entries(parts).map(([name,size])=>`${name}: ${size}`).join('\n');
  assert.ok(total<=ceilingChars,`${total} characters exceed the ${ceilingChars} ceiling\n${detail}`);
});

test('a Developer lists its own skills, not the whole catalog,',async()=>{
  const {parts}=await measured;
  const listing=Object.keys(parts).find(name=>name.startsWith('plugin skill listing'))!;
  assert.match(listing,/\(7 skills\)/);
});
