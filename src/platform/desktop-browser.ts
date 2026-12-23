import {spawn} from 'node:child_process';

/**
 * Linux: opens an address in the owner's browser with xdg-open. False when there is no desktop or it could not open.
 * Every account on the machine can read a command line, so never pass an address that signs in.
 */
export async function openOnDesktop(url:string,env:NodeJS.ProcessEnv=process.env):Promise<boolean>{
 if(!env.DISPLAY&&!env.WAYLAND_DISPLAY)return false;
 return new Promise(done=>{
  const child=spawn('xdg-open',[url],{env,detached:true,stdio:'ignore',windowsHide:true});
  // A browser that xdg-open keeps in the foreground is still running after this, and stays open.
  const slow=setTimeout(()=>done(true),5000);
  const settle=(opened:boolean)=>{clearTimeout(slow);done(opened);};
  child.once('error',()=>settle(false)).once('exit',code=>settle(code===0));
  child.unref();
 });
}
