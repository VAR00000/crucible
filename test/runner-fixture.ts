import type {FactoryStore} from '../src/store.ts';

/** A parent-process Runner stand-in must claim the same native settings as its CLI child. */
export function claimTestRunner(store:FactoryStore,environment:NodeJS.ProcessEnv){
 const previous=Object.fromEntries(Object.keys(environment).map(key=>[key,process.env[key]]));
 try{
  for(const [key,value]of Object.entries(environment)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  return store.claimRunner();
 }
 finally{for(const [key,value]of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
}
