import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {bundleWorkflowCode,DefaultLogger,Runtime,Worker} from '@temporalio/worker';

const paths=process.argv.slice(2);
if(!paths.length){
  console.error('Usage: node scripts/replay-history.mjs <history.json> [...]');
  process.exitCode=1;
}else{
  const logger=new DefaultLogger('ERROR');
  Runtime.install({logger});
  const workflowsPath=fileURLToPath(new URL('../experiments/temporal/workflows.ts',import.meta.url));
  let bundle;
  for(const path of paths){
    let summary=path;
    try{
      const exported=JSON.parse(await readFile(path,'utf8'));
      const history=exported?.history??exported;
      const started=history?.events?.[0]?.workflowExecutionStartedEventAttributes;
      summary=`${path} — ${started?.workflowType?.name??'unknown workflow'} — ${history?.events?.length??0} events`;
      if(!started?.workflowType?.name)throw Error('Missing workflow start event');
      bundle??=bundleWorkflowCode({workflowsPath,logger});
      await Worker.runReplayHistory({workflowBundle:await bundle},history,started.workflowId);
      console.log(`${summary} — replay ok`);
    }catch(error){
      process.exitCode=1;
      console.error(`${summary} — ${error}`);
    }
  }
}
