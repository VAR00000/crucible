import assert from 'node:assert/strict';
import {test} from 'node:test';
import {copilotForegroundReplyEvidence,copilotForegroundUsage,copilotForegroundReplyRendered} from './live/copilot-foreground-evidence.ts';
import {nativeStopContinuation} from '../src/agents/native-journal.ts';

test('foreground status needs current root context, findings and the actual independent verdict',()=>{
 const expected={job:'12345678-job',candidate:'candidate',fingerprint:'verified-report',input:{id:'captured-input',event:'human-event',prompt:'Report the retained review'}};
 const text='12345678: Completed. code-review found an arithmetic error (2.5) and a heading violation. Independent verification: accepted.';
 const context={turn:expected.input.id,jobs:[{id:expected.job,phase:'Completed',result:{fingerprint:expected.fingerprint},
  evidence:{verification:{candidate:expected.candidate,resultFingerprint:expected.fingerprint}}}]};
 const events:{id?:string;type:string;agentId?:string;data:any}[]=[
  {id:'human-event',type:'user.message',data:{content:expected.input.prompt,interactionId:'human-interaction'}},
  {type:'assistant.turn_start',data:{turnId:'context-turn',interactionId:'human-interaction'}},
  {type:'tool.execution_start',data:{toolName:'factory-context',toolCallId:'context-call',turnId:'context-turn'}},
  {type:'tool.execution_complete',data:{toolCallId:'context-call',turnId:'context-turn',success:true,result:{content:JSON.stringify(context)}}},
  {type:'assistant.turn_start',data:{turnId:'answer-turn',interactionId:'human-interaction'}},
  {type:'tool.execution_start',data:{toolName:'factory-answer',toolCallId:'answer-call',turnId:'answer-turn',arguments:{turn:expected.input.id,result:{discussionOnly:true}}}},
  {type:'tool.execution_complete',data:{toolCallId:'answer-call',turnId:'answer-turn',success:true}},
  {type:'assistant.message',data:{turnId:'answer-turn',interactionId:'human-interaction',content:text}},
  {type:'assistant.turn_end',data:{turnId:'answer-turn'}},
 ];
 assert.equal(copilotForegroundReplyEvidence(events,expected).text,text);
 const natural=structuredClone(events);natural[7]!.data.content=text.replace('code-review','code review');
 assert.equal(copilotForegroundReplyEvidence(natural,expected).text,natural[7]!.data.content);
 const styled=structuredClone(events);styled[7]!.data.content=text.replace('Independent verification: accepted','**Independent verification:** accepted');
 assert.equal(copilotForegroundReplyEvidence(styled,expected).text,styled[7]!.data.content);
 assert.throws(()=>copilotForegroundReplyEvidence(events.filter(event=>event.type!=='tool.execution_complete'||event.data.toolCallId!=='context-call'),expected));
 const stale=structuredClone(events);stale[1]!.data.interactionId='earlier-interaction';
 assert.throws(()=>copilotForegroundReplyEvidence(stale,expected));
 const incomplete=structuredClone(events);incomplete[7]!.data.content='12345678: Completed with code-review.';
 assert.throws(()=>copilotForegroundReplyEvidence(incomplete,expected));
 const wrong=structuredClone(events),other=structuredClone(context);other.jobs[0]!.evidence.verification.resultFingerprint='different-report';
 wrong[3]!.data.result={content:JSON.stringify(other)};
 assert.throws(()=>copilotForegroundReplyEvidence(wrong,expected));
 const continued=structuredClone(events);continued[4]!.data.interactionId='continuation';continued[7]!.data.interactionId='continuation';
 continued.splice(4,0,{id:'machine-event',type:'user.message',data:{content:nativeStopContinuation,interactionId:'continuation'}});
 assert.equal(copilotForegroundReplyEvidence(continued,expected).text,text);
 const newer=structuredClone(events);newer.splice(4,0,{id:'new-human',type:'user.message',data:{content:'A different human question',interactionId:'newer'}});
 assert.throws(()=>copilotForegroundReplyEvidence(newer,expected));
});

test('foreground usage keeps absent or partial native token evidence unknown',()=>{
 assert.equal(copilotForegroundUsage([]).input,null);
 const record={type:'session.usage_record',data:{usage:{apiCallId:'call-1',inputTokens:7,cacheReadTokens:3,outputTokens:2}}};
 assert.deepEqual(copilotForegroundUsage([record,record]),{available:true,complete:true,calls:1,input:7,cached:3,output:2});
 const partial={type:'session.usage_record',data:{usage:{apiCallId:'call-1',inputTokens:7}}};
 assert.deepEqual(copilotForegroundUsage([partial]),{available:true,complete:false,calls:1,input:7,cached:null,output:null});
});

test('foreground display proof requires an assistant block rather than quoted tool or human text',()=>{
 const reply='Assignment 12345678 is Completed. Independent verification: accepted.';
 assert.equal(copilotForegroundReplyRendered(reply,' ● '+reply+'\n\n  ❯ '),true);
 assert.equal(copilotForegroundReplyRendered(reply,' ● factory-answer\n     '+reply),false);
 assert.equal(copilotForegroundReplyRendered(reply,' ● factory-answer\n     ● '+reply),false);
 assert.equal(copilotForegroundReplyRendered(reply,'  ❯ '+reply),false);
 assert.equal(copilotForegroundReplyRendered(reply,'',0),false);
 assert.equal(copilotForegroundReplyRendered(reply,' ● '+reply,2),false);
 assert.equal(copilotForegroundReplyRendered(reply,' ● '+reply+'\n ● '+reply,2),true);
});
