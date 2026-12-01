import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {completeGlassboxExport} from './glassbox-review.ts';

if(fileURLToPath(import.meta.url)===resolve(process.argv[1]??'')){
 const [database,id]=process.argv.slice(2),exportPath=process.env.GLASSBOX_REVIEW_JSON,glassboxId=process.env.GLASSBOX_REVIEW_ID;
 if(!database||!id||!exportPath||!glassboxId){console.error('Glassbox completion metadata is incomplete');process.exitCode=1;}
 else try{console.log(JSON.stringify(await completeGlassboxExport(database,id,glassboxId,exportPath)));}
 catch(error){console.error(String(error));process.exitCode=1;}
}
