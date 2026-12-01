import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cutoverProviders} from './live/cutover-profile.ts';

test('the focused forward profile tests Copilot to Codex without repeating the qualified reverse direction',()=>{
 assert.deepEqual(cutoverProviders({forwardOnly:true}),['copilot','codex']);
});

test('existing reverse and complete profiles retain their provider order',()=>{
 assert.deepEqual(cutoverProviders({reverse:true}),['codex','copilot']);
 assert.deepEqual(cutoverProviders({}),['copilot','codex','copilot']);
 assert.throws(()=>cutoverProviders({reverse:true,forwardOnly:true}),/Choose one/);
});
