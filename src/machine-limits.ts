import {randomUUID} from 'node:crypto';
import {readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {cpus} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {checkMachineLeaseAccess} from './machine-lease-access.ts';
import {machineLeaseDatabase} from './machine-lease-settings.ts';

export interface MachineLimits {localHeavy:number;agentTurns:number}
export type MachineClass=keyof MachineLimits;

export const localJobLimit=(cores:number)=>Math.max(1,Math.floor(cores/2));
export const defaultMachineLimits=(cores:number):MachineLimits=>({
  localHeavy:localJobLimit(cores),agentTurns:Math.max(2,cores),
});

export function machineCapacity(value:unknown,field:string):number {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)throw Error(`${field} must be a positive integer.`);
  return value;
}

export function parseMachineLimits(value:unknown,field='machineLimits'):Partial<MachineLimits> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error(`${field} must be an object.`);
  const limits:Partial<MachineLimits>={};
  for(const [key,capacity] of Object.entries(value)){
    if(key!=='localHeavy'&&key!=='agentTurns')throw Error(`Unknown field ${field}.${key}.`);
    limits[key]=machineCapacity(capacity,`${field}.${key}`);
  }
  return limits;
}

export const machineLimitsFile=(leasePath:string):string=>join(dirname(leasePath),'machine-limits.json');

function readConfig(file:string):Record<string,unknown>|undefined {
  try{
    const config:unknown=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if(!config||typeof config!=='object'||Array.isArray(config))throw Error('Expected a JSON object.');
    return config as Record<string,unknown>;
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return;
    throw Error(`Cannot read machine limits from ${file}. ${(error as Error).message}`,{cause:error});
  }
}

const configuredLimits=(file:string,config:Record<string,unknown>|undefined):Partial<MachineLimits>=>
  config?.machineLimits===undefined?{}:parseMachineLimits(config.machineLimits,`${file}: machineLimits`);

export function readMachineLimits(file:string|undefined,defaults=defaultMachineLimits(cpus().length)):MachineLimits {
  return file?{...defaults,...configuredLimits(file,readConfig(file))}:defaults;
}

export function configureMachineLimits(file:string,changes:Partial<MachineLimits>={}):MachineLimits {
  if(!Object.keys(changes).length)return readMachineLimits(file);
  checkMachineLeaseAccess(join(dirname(file),machineLeaseDatabase),true);
  // Serialize competing setup and init updates. Closing the connection releases the lock.
  using lock=new DatabaseSync(file+'.lock.sqlite');
  lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
  const config=readConfig(file),current=configuredLimits(file,config);
  const next={...current,...changes};
  if(Object.keys(changes).some(key=>current[key as MachineClass]!==next[key as MachineClass])){
    const temp=file+'.'+randomUUID()+'.tmp';
    try {
      writeFileSync(temp,JSON.stringify({...config??{version:1},machineLimits:next},null,2)+'\n',{flag:'wx',mode:0o600});
      renameSync(temp,file);
    } finally {rmSync(temp,{force:true});}
  }
  return {...defaultMachineLimits(cpus().length),...next};
}

export interface MachineOccupancy {used:number;limit:number}
export type MachineUsage=Record<MachineClass,MachineOccupancy>;
export const machineOccupancyText=({used,limit}:MachineOccupancy)=>`${used}/${limit}`;
