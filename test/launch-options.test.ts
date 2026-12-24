import assert from 'node:assert/strict';
import {test} from 'node:test';
import {launchOptions} from '../src/agents/launch-options.ts';

test('yolo is opt-in and does not become the command or project path',()=>{
 assert.deepEqual(launchOptions([]),{args:[],yolo:false});
 for(const input of [['--yolo'],['--yolo','--yolo']])assert.deepEqual(launchOptions(input),{args:[],yolo:true});
 assert.deepEqual(launchOptions(['submit','project.json','--yolo','--state','state']),{args:['submit','project.json','--state','state'],yolo:true});
});

test('normal mode can be requested explicitly for secondary admission without ambiguous flags',()=>{
 assert.deepEqual(launchOptions(['submit','project.json','brief.json','--no-yolo']),{args:['submit','project.json','brief.json'],yolo:false});
 assert.throws(()=>launchOptions(['--yolo','--no-yolo']),/either/);
});
