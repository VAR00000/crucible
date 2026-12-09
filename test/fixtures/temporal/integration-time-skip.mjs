import {defineQuery,defineSignal,setHandler,sleep} from '@temporalio/workflow';

export const interceptors=()=>({inbound:[{
  execute(input,next){
    let elapsed=0;
    setHandler(defineQuery('fixtureElapsed'),()=>elapsed);
    setHandler(defineSignal('fixtureAdvanceClock'),async()=>{
      const started=Date.now();
      await sleep('35 minutes');
      elapsed=Date.now()-started;
    });
    return next(input);
  },
}]});
