// Replays the stream-json and transcript shapes observed from Claude Code 2.1.332 print mode.
import {appendFileSync,existsSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
const args=process.argv.slice(2),scenario=process.env.FAKE_CLAUDE_SCENARIO??'complete';
const input=readFileSync(0,'utf8');
writeFileSync(process.env.FAKE_CLAUDE_ARGS,JSON.stringify({args,cwd:process.cwd(),stdin:input,background:process.env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS}));
const value=flag=>args.includes(flag)?args[args.indexOf(flag)+1]:undefined;
const session=value('--session-id')??value('--resume'),model=scenario==='wrong-model'?'claude-sonnet-5-5':'claude-haiku-5-5';
const transcript=join(process.env.CLAUDE_CONFIG_DIR,'projects',process.cwd().replace(/[^a-zA-Z0-9]/g,'-'));mkdirSync(transcript,{recursive:true});
const row=(stop,effort=value('--effort'))=>appendFileSync(join(transcript,session+'.jsonl'),JSON.stringify({type:'assistant',isSidechain:false,sessionId:session,version:'2.1.332',cwd:process.cwd(),effort,message:{model,stop_reason:stop}})+'\n');
const emit=event=>process.stdout.write(JSON.stringify({...event,session_id:session})+'\n');
const init=()=>emit({type:'system',subtype:'init',cwd:process.cwd(),model,claude_code_version:'2.1.332',permissionMode:scenario==='prompting'?'default':value('--permission-mode')});
// Claude Code counts a session's usage on from the state its last process saved in the transcript.
const totals=()=>{
 if(scenario!=='cost-state')return {};
 const file=join(transcript,session+'.jsonl'),saved=readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line)).findLast(entry=>entry.type==='cost-state')?.modelUsage[model];
 const modelUsage={[model]:{inputTokens:7+(saved?.inputTokens??0),outputTokens:2+(saved?.outputTokens??0),cacheReadInputTokens:saved?.cacheReadInputTokens??0,cacheCreationInputTokens:1+(saved?.cacheCreationInputTokens??0)}};
 appendFileSync(file,JSON.stringify({type:'cost-state',sessionId:session,modelUsage})+'\n');
 return {modelUsage};
};
init();
if(scenario==='probe-budget'){
 emit({type:'stream_event',parent_tool_use_id:null,event:{type:'message_start',message:{id:'probe',usage:{input_tokens:16,output_tokens:1}}}});
 emit({type:'stream_event',parent_tool_use_id:null,event:{type:'message_delta',usage:{output_tokens:40}}});
 await new Promise(resolve=>setTimeout(resolve,1500));
 writeFileSync(process.env.FAKE_CLAUDE_ARGS+'.continued','The provider kept working past the budget');
 const answer='{"candidate":"abc123","summary":"done"}';
 emit({type:'assistant',parent_tool_use_id:null,message:{id:'probe',model,content:[{type:'text',text:answer}]}});row('end_turn');
 emit({type:'result',subtype:'success',is_error:false,result:answer,num_turns:1});
 process.exit(0);
}
if(scenario==='limit'&&!args.includes('--resume')){
 const limit=process.env.FAKE_CLAUDE_LIMIT??"You've hit your 5-hour limit · resets 3pm (Europe/Berlin)";
 emit({type:'assistant',parent_tool_use_id:null,message:{model,content:[{type:'text',text:'Reading the brief.'}]}});row('end_turn');
 emit({type:'assistant',parent_tool_use_id:null,message:{model,content:[{type:'text',text:limit}]}});
 emit({type:'result',subtype:'success',is_error:true,result:limit,num_turns:1});
 process.exit(1);
}
// Ended by the system in the middle of the turn; Windows reports an access violation.
if(['killed','killed-waiting','gave-up','terminated'].includes(scenario)){
 emit({type:'assistant',parent_tool_use_id:null,message:{model,content:[{type:'text',text:'Reading the brief.'}]}});row('end_turn');
 if(scenario==='gave-up')process.exit(1);
 // Claude Code catches SIGTERM and ends with a code, in the middle of a line.
 if(scenario==='terminated'){await new Promise(resolve=>process.stdout.write('{"type":"assistant","message":{"con',resolve));process.exit(143);}
 // Out of memory while a background task runs, in the middle of a line.
 if(scenario==='killed-waiting'){
  emit({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'task1'}]});
  emit({type:'result',subtype:'success',is_error:false,result:'Still waiting for the tests.',num_turns:1});
  await new Promise(resolve=>process.stdout.write('{"type":"assistant","message":{"con',resolve));
 }
 if(process.platform==='win32')process.exit(-1073741819);
 process.kill(process.pid,'SIGKILL');await new Promise(()=>{setInterval(()=>{},1000);});
}
// No connection: 'offline' until the second resume, 'unreachable' for good. 'signed-out' has no working sign-in until the second resume.
if(scenario==='unreachable'||['offline','signed-out'].includes(scenario)&&!existsSync(process.env.FAKE_CLAUDE_ARGS+'.tried-again')){
 if(args.includes('--resume'))writeFileSync(process.env.FAKE_CLAUDE_ARGS+'.tried-again','');
 const signedOut=scenario==='signed-out',answer=signedOut?'Failed to authenticate. API Error: 401 OAuth token has expired.':'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED).';
 // As Claude Code 2.1.358 tells its own retries and its own messages.
 for(let attempt=1;attempt<=(signedOut?2:5);attempt++)emit({type:'system',subtype:'api_retry',attempt,max_retries:10,retry_delay_ms:1,error_status:signedOut?401:null,error:signedOut?'authentication_failed':'unknown'});
 emit({type:'assistant',parent_tool_use_id:null,message:{model:'<synthetic>',content:[{type:'text',text:answer}]}});row('end_turn');
 emit({type:'result',subtype:'success',is_error:true,result:answer,num_turns:1});
 process.exit(1);
}
emit({type:'assistant',parent_tool_use_id:null,message:{model,content:[{type:'tool_use',id:'toolu_bg',name:'Agent',input:{run_in_background:true,prompt:'x'}}]}});row('tool_use');
emit({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'task1'}]});
emit({type:'user',parent_tool_use_id:null,message:{content:[{type:'tool_result',tool_use_id:'toolu_bg',content:'Async agent launched'}]}});
emit({type:'assistant',parent_tool_use_id:'toolu_bg',message:{model,content:[{type:'text',text:'child report'}]}});
emit({type:'assistant',parent_tool_use_id:null,message:{model,content:[{type:'text',text:'Still waiting for the subagent.'}]}});row('end_turn');
emit({type:'result',subtype:'success',is_error:false,result:'Still waiting for the subagent.',num_turns:1});
if(scenario==='orphaned-task')process.exit(0);
await new Promise(resolve=>setTimeout(resolve,400));
emit({type:'system',subtype:'background_tasks_changed',tasks:[]});
init();
const reminded=input.startsWith('Your last message did not contain the JSON');
const answer=scenario==='failed'?'API error':scenario==='prose'&&!reminded?'All done: the change is committed.'
 :scenario==='invariants'?JSON.stringify({candidate:'abc123',pass:true,...(input.includes('"invariants" with one')?{invariants:[{index:1,status:'held',evidence:'cents only'}]}:{})})
 :process.env.FAKE_CLAUDE_ANSWER??'{"candidate":"abc123","summary":"done"}';
emit({type:'assistant',parent_tool_use_id:null,message:{model,content:[{type:'text',text:answer}]}});row('end_turn',scenario==='wrong-effort'?'high':undefined);
emit({type:'result',subtype:scenario==='failed'?'error_during_execution':'success',is_error:scenario==='failed',result:answer,num_turns:2,
 usage:{input_tokens:7,output_tokens:2,cache_read_input_tokens:0,cache_creation_input_tokens:1},...totals()});
