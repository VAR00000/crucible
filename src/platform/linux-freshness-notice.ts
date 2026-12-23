import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';

/**
 * Show a freshness notice through the desktop's notification service. False when there is no session bus, tool or
 * service; delivery then retries at a later start, with the same limits as on Windows.
 */
export async function showLinuxFreshnessNotice(message:string):Promise<boolean>{
 const runtime=process.env.XDG_RUNTIME_DIR,socket=runtime?join(runtime,'bus'):undefined;
 const bus=process.env.DBUS_SESSION_BUS_ADDRESS??(socket&&existsSync(socket)?'unix:path='+socket:undefined);
 if(!bus)return false;
 const title='Matt Pocock skill freshness';
 const commands:[string,string[]][]=[
  ['notify-send',['--app-name=Crucible','--',title,message]],
  ['gdbus',['call','--session','--dest','org.freedesktop.Notifications','--object-path','/org/freedesktop/Notifications',
   '--method','org.freedesktop.Notifications.Notify',
   // Typed GVariant text, so gdbus needs no introspection to read the arguments.
   '"Crucible"','uint32 0','""',JSON.stringify(title),JSON.stringify(message),'@as []','@a{sv} {}','int32 10000']],
 ];
 for(const [command,args] of commands){
  try{
   await promisify(execFile)(command,args,{timeout:10_000,windowsHide:true,env:{...process.env,DBUS_SESSION_BUS_ADDRESS:bus}});
   return true;
  }catch(error){
   // Only a missing tool leads to the next one: a second tool cannot reach a service the first one could not.
   if((error as NodeJS.ErrnoException).code!=='ENOENT')return false;
  }
 }
 return false;
}
