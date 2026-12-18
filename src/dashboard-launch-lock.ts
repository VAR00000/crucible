import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

/**
 * One dashboard launch per state at a time, so two launches never pick the same port before either records itself.
 * Kept out of worker-ownership.ts: an older activator copies its own worker-ownership.ts beside the current launch code.
 */
export async function lockDashboardLaunch(state:string):Promise<DatabaseSync> {
  const database=new DatabaseSync(join(state,'dashboard-launch.sqlite'));
  const deadline=Date.now()+60_000;
  try {
    while(true) {
      try {database.exec('BEGIN IMMEDIATE');return database;}
      catch(error) {
        if((error as {errcode?:number}).errcode!==5)throw error;
        if(Date.now()>=deadline)throw Error('Another dashboard launch for this state is still in progress');
      }
      await delay(100);
    }
  } catch(error) {database.close();throw error;}
}
