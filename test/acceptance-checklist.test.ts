import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {acceptanceBodyHash,acceptanceHash,acceptanceSection,planAcceptanceUpdate} from '../src/checks/acceptance-checklist.ts';

test('a checkbox outside the registered acceptance section is part of the original prose',()=>{
  const items=[{text:'Export CSV',met:true}];
  const prefix='Example setup:\n- [ ] Make a sample file\n\n';
  const written=prefix+acceptanceSection(['Export CSV']);
  const current=written.replace('- [ ] Make a sample file','- [x] Make a sample file');
  const update=planAcceptanceUpdate(current,items,acceptanceBodyHash(written,prefix.length),prefix.length);
  assert.ok(update.conflict);
  assert.equal(update.body,current);
});

test('only the registered copy of an identical checklist is eligible',()=>{
  const items=[{text:'Export CSV',met:true}];
  const section=acceptanceSection(['Export CSV']);
  const prefix=['~~~md',section,'~~~',''].join('\n');
  const written=prefix+section,hash=acceptanceBodyHash(written,prefix.length);
  assert.equal(planAcceptanceUpdate(written,items,hash,prefix.length).body,prefix+section.replace('- [ ]','- [x]'));
  assert.ok(planAcceptanceUpdate(written,items,hash,'~~~md\n'.length).conflict);
});

test('duplicate registered criteria stay blank and uniquely verified criteria are ticked',()=>{
  const items=['Export CSV','Save a report','Export CSV'].map(text=>({text,met:true}));
  const written=acceptanceSection(items.map(item=>item.text));
  const update=planAcceptanceUpdate(written,items,acceptanceBodyHash(written,0),0);
  assert.deepEqual(update.ticked,['Save a report']);
  assert.deepEqual(update.repeated,['Export CSV']);
  assert.equal(update.body,written.replace('- [ ] Save a report','- [x] Save a report'));
});

test('a legacy section hash or missing registration falls back to a comment',()=>{
  const items=[{text:'Export CSV',met:true}];
  const section=acceptanceSection(['Export CSV']);
  assert.ok(section.startsWith('<!-- crucible:acceptance -->'));
  assert.ok(planAcceptanceUpdate(section,items,acceptanceHash(section),0).conflict);
  assert.ok(planAcceptanceUpdate(section,items,acceptanceBodyHash(section,0)).conflict);
});
