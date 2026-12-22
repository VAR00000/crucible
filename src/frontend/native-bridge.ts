import {appendFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {openNativeFactory} from './native-tools.ts';
import {claudeHookCapture} from '../agents/claude-frontend.ts';
import {nativeForegroundMeter} from './native-foreground-cost.ts';

// CLI hooks capture actual submitted human input; model tools cannot call them.
const mode=process.argv[2],bindingPath=process.argv[3]!;
let input='';for await(const chunk of process.stdin)input+=chunk;
const payload=JSON.parse(input||'{}');
if(mode==='claude-stop'){
  // Claude's Stop event fires only for the main agent when it finishes a turn. With no readable binding (a resumed or
  // replaced conversation) there is no unanswered input to hold the turn for: record why and let the turn end quietly.
  try{
    if(payload.hook_event_name!=='Stop')throw Error('Invalid Claude Stop payload');
    const factory=openNativeFactory(bindingPath);
    try{const result=nativeForegroundMeter(factory,bindingPath).stop('end_turn');if(result)process.stdout.write(JSON.stringify(result));}
    finally{factory.close();}
  }catch(error){
    try{appendFileSync(join(dirname(bindingPath),'claude-stop-hook.log'),new Date().toISOString()+' '+String(error)+'\n');}catch{/* Best effort. */}
  }
}else if(mode==='claude-hook'){
  try{
    const factory=openNativeFactory(bindingPath);
    try{
      const result=nativeForegroundMeter(factory,bindingPath).submit(claudeHookCapture(payload));
      if(result)process.stdout.write(JSON.stringify(result));
    }finally{factory.close();}
  }catch(error){process.stdout.write(JSON.stringify({decision:'block',reason:String(error)}));}
}else{
  const factory=openNativeFactory(bindingPath);
  try{
    if(mode==='hook'){
      const result=factory.capture(payload);if(result)process.stdout.write(JSON.stringify(result));
    }
    else if(mode==='stop'){
      const result=factory.stop(payload.stopReason,payload.agentId);if(result)process.stdout.write(JSON.stringify(result));
    }
    else throw Error('Expected native hook or stop mode');
  }finally{factory.close();}
}
