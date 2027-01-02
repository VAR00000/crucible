// Execute the Git effect inside the existing retained native invocation boundary.
import {DatabaseSync} from 'node:sqlite';
import {GitDelivery,TargetCollision,TargetObstructed,TargetWorktreeDirty} from '../project/git.ts';
import {jointPublicationExpired} from './publication-ownership.mjs';

const {database,invocation,publication,project,candidate,base}=JSON.parse(process.argv[2]);
const lock=new DatabaseSync(database);
try{
  lock.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE');
  const retained=JSON.parse(lock.prepare('SELECT document FROM ownership WHERE id=1').get()?.document??'null');
  if(retained?.effect?.kind!=='temporal-delivery'||retained.effect.invocation!==invocation
    ||retained.effect.publication?.id!==publication||retained.effect.candidate!==candidate||retained.effect.base!==base)
    throw Error('Publication no longer owns its retained reservation');
  if(jointPublicationExpired(retained))throw Error('The joint publication reservation has expired');
  const git=new GitDelivery();
  await git.publish(project,candidate,base);
  if(await git.target(project)!==candidate)throw Error('Target does not contain the verified candidate');
  lock.exec('COMMIT');
  console.log(JSON.stringify({candidate,base,publication}));
}catch(error){
  if(error instanceof TargetWorktreeDirty||error instanceof TargetCollision)
    console.log(JSON.stringify({candidate,base,publication,dirtyPaths:error.paths}));
  else if(error instanceof TargetObstructed)
    console.log(JSON.stringify({candidate,base,publication,dirtyPaths:error.paths,finding:error.message,resumeCondition:error.resume}));
  throw error;
}finally{if(lock.isTransaction)lock.exec('ROLLBACK');lock.close();}
