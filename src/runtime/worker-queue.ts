import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {migratedIdentity} from '../platform/state-home.ts';

export function factoryTaskQueue(state:string):string {
  return 'herdr-factory-' + createHash('sha256').update(state).digest('hex').slice(0,24);
}

export function stateTaskQueue(stateFile:string):string {
  const real=realpathSync.native(stateFile),legacy=migratedIdentity(dirname(real));
  const identity=legacy?join(legacy,basename(real)):real;
  return factoryTaskQueue(process.platform==='win32'?identity.toLowerCase():identity);
}
