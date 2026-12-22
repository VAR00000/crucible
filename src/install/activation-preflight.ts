import {createServer} from 'node:net';
import {checkDashboardCredentials,dashboardCredentials} from '../platform/dashboard-auth.ts';
import {dashboardListeners} from '../dashboard-launch.ts';
import {inspectWindowsProcesses,type InstallationProcess} from './installation-processes.ts';

function probeDashboardPort(port:number):Promise<void>{
  return new Promise((resolve,reject)=>{
    const server=createServer();
    server.once('error',error=>reject(Error(`Dashboard port ${port} is unavailable. ${error.message}`,{cause:error})));
    server.listen(port,'127.0.0.1',()=>server.close(error=>error?reject(error):resolve()));
  });
}

/** A selected dashboard port must be bindable or belong to a dashboard this activation can stop. */
export async function inspectActivationPort(port:number,inspect:()=>InstallationProcess[],{
  listeners=dashboardListeners,listenerCommand=(pid:number)=>inspectWindowsProcesses(pid)[0]?.commandLine,probePort=probeDashboardPort,
}={}):Promise<InstallationProcess[]>{
  if(!Number.isInteger(port)||port<1||port>65535)throw Error(`Invalid dashboard port ${port}.`);
  const sockets=listeners().filter(item=>item.port===port);
  const rejectListener=({pid}:{pid:number},cause?:unknown):never=>{
    const message=`Dashboard port ${port} is held by PID ${pid}, whose checkout could not be verified.`;
    if(cause!==undefined)throw Error(`${message} ${cause instanceof Error?cause.message:String(cause)}`,{cause});
    let command;
    try{command=listenerCommand(pid);}catch{/* The PID still identifies the listener for the owner. */}
    throw Error(`${message} Close it before activating. Command line: ${command || '(unavailable)'}`);
  };
  let processes;
  try{processes=inspect();}
  catch(error){
    if(sockets.length)rejectListener(sockets[0]!,error);
    throw error;
  }
  const foreign=sockets.find(({pid})=>!processes.some(process=>process.kind==='dashboard'&&process.pid===pid));
  if(foreign)rejectListener(foreign);
  if(!sockets.length)await probePort(port);
  return processes;
}

export function checkActivationCredentials(defaultState:string,processes:InstallationProcess[],localAppData?:string):void{
  const states=new Set([defaultState,...processes.filter(process=>process.kind==='dashboard').map(process=>process.state)]);
  for(const state of states)checkDashboardCredentials(dashboardCredentials(state,localAppData));
}
