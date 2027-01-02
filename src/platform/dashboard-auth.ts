import {spawnSync} from 'node:child_process';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {chmodSync,closeSync,existsSync,lstatSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import type {IncomingMessage} from 'node:http';
import {homedir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {globalConfigFile,stateIdentity} from './state-home.ts';
import {windowsPathAccess} from './windows-job.ts';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';

// A migrated state keeps its pre-migration identity, so its credential directory, cookies and sessions survive the move.
const stateKey=(state:string)=>{
 const path=stateIdentity(state);
 return process.platform==='win32'?path.toLowerCase():path;
};
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
/** LOCALAPPDATA, which entry points fill from the XDG data home off Windows; the home directory when it is unset there. */
const credentialBase=()=>process.env.LOCALAPPDATA??(process.platform==='win32'?undefined:homedir());
/** The credential directory as Herdr Factory named it; read while no Crucible-named one exists. */
export const legacyDashboardCredentials=(state:string,base=credentialBase())=>{
 if(!base)throw Error('The dashboard needs a user-private credential directory.');
 return join(base,'herdr-factory-dashboard-'+hash(stateKey(state)).slice(0,24));
};
export const dashboardCredentials=(state:string,base=credentialBase())=>{
 if(!base)throw Error('The dashboard needs a user-private credential directory.');
 const current=join(base,'crucible-dashboard-'+hash(stateKey(state)).slice(0,24)),legacy=legacyDashboardCredentials(state,base);
 return !existsSync(current)&&existsSync(legacy)?legacy:current;
};
export const dashboardPreview=(env:NodeJS.ProcessEnv=process.env)=>env.HF_DASHBOARD_PREVIEW==='1';
const keyFile=(directory:string)=>join(directory,'owner-key');
const sessionFile=(directory:string)=>join(directory,'sessions.json');
const sessionLock=(sessions:string)=>sessions+'.lock';
/**
 * The lock holds no secret, but every file here has to be private. SQLite creates a missing file with the usual permissions of the
 * account, which others may read, and then no update started (up to 1.8.4). An existing one of the same account is made private.
 */
function privateLock(lock:string):void{
 if(process.platform==='win32')return;
 try{closeSync(openSync(lock,'wx',0o600));}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 repairLock(lock);
}
function repairLock(lock:string):void{
 const stat=process.platform==='win32'?undefined:lstatSync(lock,{throwIfNoEntry:false});
 if(stat?.isFile()&&stat.uid===process.getuid?.()&&(stat.mode&0o077)!==0)chmodSync(lock,0o600);
}
export const dashboardRecordFile=(directory:string)=>join(directory,'server.json');
export const dashboardNotificationsFile=(directory:string)=>join(directory,'notifications.sqlite');
const ACL_ERROR='The dashboard credential directory and files must be accessible only to your Windows account.';
const ACL_REJECTED=10;
type CredentialPathMode='file'|'check-directory'|'create-directory';

function windowsPrivate(path:string,mode:CredentialPathMode):void{
 // Create the directory with its final ACL, then verify owner, access rules and reparse-point status.
 const script=`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
${windowsPathAccess}
try {
  $path = $env:HF_DASHBOARD_CREDENTIAL_PATH
  $mode = $env:HF_DASHBOARD_CREDENTIAL_MODE
  if ($mode -eq 'check-directory' -and -not (Test-Path -LiteralPath $path)) {
    [void](Get-Acl -LiteralPath ([IO.Path]::GetDirectoryName($path)))
    exit 0
  }
  if ($mode -eq 'create-directory' -and -not (Test-Path -LiteralPath $path)) {
    [void][IO.Directory]::CreateDirectory($path, (New-ProtectedDirectoryAcl -OwnerOnly))
  }
  $item = Get-Item -LiteralPath $path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit ${ACL_REJECTED} }
  if ($item.PSIsContainer -ne ($mode -ne 'file')) { exit ${ACL_REJECTED} }
  $raw = Read-PathAcl $path ($mode -ne 'file') $false
  if ($raw.Owner.Value -notin @($sid, $administrators)) { exit ${ACL_REJECTED} }
  if ($item.PSIsContainer -and !($raw.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected)) { exit ${ACL_REJECTED} }
  if (!$raw.DiscretionaryAcl -or $raw.DiscretionaryAcl.Count -eq 0) { exit ${ACL_REJECTED} }
  foreach ($ace in $raw.DiscretionaryAcl) {
    if ($ace.SecurityIdentifier.Value -ne $sid -or $ace.AceQualifier -ne 'AccessAllowed') { exit ${ACL_REJECTED} }
  }
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;
 const result=spawnSync(join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
  ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
  {env:windowsPowerShellEnvironment({...process.env,HF_DASHBOARD_CREDENTIAL_PATH:path,HF_DASHBOARD_CREDENTIAL_MODE:mode}),
    stdio:['ignore','ignore','pipe'],encoding:'utf8',windowsHide:true,timeout:60_000});
 if(result.status===0)return;
 if(result.status===ACL_REJECTED)throw Error(ACL_ERROR);
 const failure=result.error as NodeJS.ErrnoException|undefined;
 const detail=failure?.code==='ETIMEDOUT'?'Windows PowerShell timed out.':
  result.stderr?.trim()||failure?.message||`Windows PowerShell exited (${result.status??result.signal??'unknown status'}).`;
 throw Error('The dashboard permission check could not run: '+detail.split(/[\r\n]/,1)[0]);
}

function verifyCredentialPath(path:string,mode:CredentialPathMode):void{
 if(process.platform==='win32'){windowsPrivate(path,mode);return;}
 if(mode==='create-directory'){
  // A new Linux account may not have its data folder yet.
  mkdirSync(dirname(path),{recursive:true,mode:0o700});
  try{mkdirSync(path,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 }
 if(mode==='check-directory'&&!lstatSync(path,{throwIfNoEntry:false})){
  statSync(dirname(path));
  return;
 }
 const stat=lstatSync(path);
 if((mode==='file'?!stat.isFile():!stat.isDirectory())||stat.uid!==process.getuid?.()||(stat.mode&0o077)!==0)
  throw Error(`The dashboard credential directory and files must be accessible only to your account. Check the owner and the permissions of ${path}.`);
}

export function checkCredentialPath(path:string,createDirectory=false):void{
 verifyCredentialPath(path,createDirectory?'create-directory':'file');
}

export const checkCredentialDirectory=(path:string)=>verifyCredentialPath(path,'check-directory');

const KEY_TEXT=/[A-Za-z0-9_-]{43}/;
const VALID_KEY=new RegExp(`^${KEY_TEXT.source}$`);
function readOwnerKey(file:string):string{
 const key=readFileSync(file,'utf8').trim();
 if(!VALID_KEY.test(key))throw Error(`The dashboard owner key ${file} is invalid.`);
 return key;
}

/** Detect the selected state's owner key without creating dashboard credentials. */
export function containsDashboardOwnerKey(state:string,text:string):boolean{
 if(!KEY_TEXT.test(text))return false;
 const directory=dashboardCredentials(state),file=keyFile(directory);
 if(!lstatSync(file,{throwIfNoEntry:false}))return false;
 checkCredentialDirectory(directory);
 checkCredentialPath(file);
 return text.includes(readOwnerKey(file));
}

/** Exercise the dashboard's permission check and verify any existing credentials without creating files. */
export function checkDashboardCredentials(directory:string):void{
 checkCredentialDirectory(directory);
 const key=keyFile(directory),sessions=sessionFile(directory);
 repairLock(sessionLock(sessions));
 for(const path of [key,dashboardRecordFile(directory),sessions,sessionLock(sessions),dashboardNotificationsFile(directory)]){
  if(!lstatSync(path,{throwIfNoEntry:false}))continue;
  checkCredentialPath(path);
  if(path===key)readOwnerKey(key);
 }
}

/** The state's key; a present but invalid or truncated key file fails closed instead of being trusted or replaced. */
export function ownerKey(directory:string):string{
 checkCredentialPath(directory,true);
 const file=keyFile(directory);
 try{writeFileSync(file,randomBytes(32).toString('base64url'),{flag:'wx',mode:0o600});}
 catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 checkCredentialPath(file);
 return readOwnerKey(file);
}
const scope=(state:string,port:number)=>hash(JSON.stringify([stateKey(state),port])).slice(0,16);
export const ownerCookie=(state:string,port:number)=>'hf_owner_'+scope(state,port);
// Cookies use host scope. Give the local owner page a different host from ordinary loopback services.
export const ownerOrigin=(state:string,port:number)=>`http://hf-${scope(state,port)}.localhost:${port}`;
const BOOTSTRAP_MS=5*60_000;
// The launcher and dashboard can observe slightly different wall times.
const BOOTSTRAP_CLOCK_SKEW_MS=1000;
const sign=(key:string,parts:unknown[])=>createHmac('sha256',Buffer.from(key,'base64url')).update(JSON.stringify(parts)).digest('base64url');
/** Purpose tag that keeps a local sign-in nonce from ever being accepted as a link token, and the other way round. */
const LOCAL_SIGNIN='local-signin';
export function ownerLink(origin:string,key:string,instance:string,now=Date.now()):string{
 const payload=randomBytes(32).toString('base64url')+'.'+(now+BOOTSTRAP_MS);
 const token=payload+'.'+sign(key,[instance,origin,payload]);
 const url=new URL('/',origin);
 url.searchParams.set('bootstrap',token);
 return url.href;
}

export const same=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
function cookieKey(request:Pick<IncomingMessage,'headers'>,cookieName:string):string|undefined{
 for(const part of (request.headers.cookie??'').split(';')){
  const [name,...value]=part.trim().split('=');
  // A malformed credential is simply no credential.
  if(name===cookieName)try{return decodeURIComponent(value.join('='));}catch{return;}
 }
 return;
}
/** A session lives this long and slides on use, so a phone stays signed in; renewal is written at most hourly. */
export const SESSION_MS=30*86400_000;
const RENEW_MS=3600_000;
interface StoredSession {origin:string;expires:number;proof:string;kind?:'local';created?:number;pid?:number}
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
function withSessionMutation<T>(file:string|undefined,change:()=>T):T{
 if(!file)return change();
 privateLock(sessionLock(file));
 const lock=new DatabaseSync(sessionLock(file));
 try{lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');return change();}
 finally{lock.close();}
}
/**
 * Owner sessions, kept in the user-private credential directory as hashes of their secrets, so they survive a
 * dashboard restart or an activation. `crucible dashboard --revoke` deletes the file: every device is signed out.
 */
export class DashboardSessions {
 private readonly used=new Map<string,number>();
 private sessions=new Map<string,StoredSession>();
 private stamp="";
 private readonly key:string;
 private readonly instance:string;
 private readonly file:string|undefined;
 constructor(key:string,instance:string,directory?:string){this.key=key;this.instance=instance;this.file=directory?sessionFile(directory):undefined;this.load();}
 private mutate<T>(change:()=>T):T{
  return withSessionMutation(this.file,()=>{this.stamp="";return change();});
 }
 private load():void{
  if(!this.file)return;
  let current:string;
  try{const stat=statSync(this.file);current=stat.mtimeMs+":"+stat.size;}
  catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;this.sessions.clear();this.stamp="";return;}
  if(current===this.stamp)return;
  checkCredentialPath(this.file);
  try{
   const value=JSON.parse(readFileSync(this.file,"utf8")) as Record<string,StoredSession>;
   this.sessions=new Map(Object.entries(value).filter(([id,item])=>/^[a-f0-9]{64}$/.test(id)&&typeof item?.origin==="string"
     &&Number.isFinite(item.expires)&&/^[a-f0-9]{64}$/.test(item.proof)));
  }catch{this.sessions.clear();}
  this.stamp=current;
 }
 private save(now=Date.now()):void{
  for(const [id,session] of this.sessions)if(session.expires<=now)this.sessions.delete(id);
  if(!this.file)return;
  const staging=this.file+"."+randomBytes(6).toString("hex")+".tmp";
  writeFileSync(staging,JSON.stringify(Object.fromEntries(this.sessions)),{flag:"wx",mode:0o600});
  renameSync(staging,this.file);
  const stat=statSync(this.file);this.stamp=stat.mtimeMs+":"+stat.size;
 }
 exchange(token:string,origin:string,now=Date.now(),purpose?:string,local?:{pid?:number}):{credential:string;proof:string}|undefined{
  const [nonce,expiry,signature,...rest]=token.split(".");
  const expires=Number(expiry);
  if(!nonce||!VALID_KEY.test(nonce)||!signature||rest.length||!/^\d+$/.test(expiry??"")||expires<=now||expires>now+BOOTSTRAP_MS+BOOTSTRAP_CLOCK_SKEW_MS
    ||!same(signature,sign(this.key,purpose?[this.instance,purpose,origin,nonce+"."+expiry]:[this.instance,origin,nonce+"."+expiry])))return;
  for(const [id,end] of this.used)if(end<=now)this.used.delete(id);
  if(this.used.has(nonce))return;
  this.used.set(nonce,expires);
  return this.mutate(()=>{
   this.load();
   const credential=randomBytes(32).toString("base64url");
   const proof=randomBytes(32).toString("base64url");
   this.sessions.set(digest(credential),{origin,expires:now+SESSION_MS,proof:digest(proof),...(local?{kind:'local' as const,created:now,...(local.pid?{pid:local.pid}:{})}:{})});
   this.save(now);
   return {credential,proof};
  });
 }
 /** A single-use five-minute nonce for sign-in from the Factory machine's own browser; it opens no session by itself. */
 localNonce(origin:string,now=Date.now()):string{
  const payload=randomBytes(32).toString("base64url")+"."+(now+BOOTSTRAP_MS);
  return payload+"."+sign(this.key,[this.instance,LOCAL_SIGNIN,origin,payload]);
 }
 exchangeLocal(nonce:string,origin:string,pid?:number,now=Date.now()){return this.exchange(nonce,origin,now,LOCAL_SIGNIN,{pid});}
 /** Sessions opened from the page without a link in the last 24 hours that are still live, newest last: the owner's record of them. */
 recentLocalSessions(now=Date.now()):{created:number;pid?:number}[]{
  this.load();
  return [...this.sessions.values()].filter(item=>item.kind==='local'&&Number.isFinite(item.created)&&item.expires>now&&now-item.created!<24*60*60_000&&item.created!<=now+60_000)
   .map(item=>({created:item.created!,...(item.pid?{pid:item.pid}:{})})).sort((a,b)=>a.created-b.created);
 }
 private session(request:Pick<IncomingMessage,"headers">,cookieName:string,origin:string,requireProof:boolean,now=Date.now()){
  this.load();
  const credential=cookieKey(request,cookieName);
  if(!credential)return;
  const id=digest(credential),session=this.sessions.get(id);
  const proof=request.headers["x-hf-owner-origin"];
  return session&&session.origin===origin&&session.expires>now
    &&(!requireProof||typeof proof==="string"&&same(digest(proof),session.proof))
    &&(request.headers.origin===undefined||request.headers.origin===origin)?{id,session}:undefined;
 }
 isOwner(request:Pick<IncomingMessage,"headers">,cookieName:string,origin:string,requireProof:boolean):boolean{
  return !!this.session(request,cookieName,origin,requireProof);
 }
 /** Slides an owner session forward; returns its credential when the cookie should be set again. */
 renew(request:Pick<IncomingMessage,"headers">,cookieName:string,origin:string,now=Date.now()):string|undefined{
  const due=()=>{
   const found=this.session(request,cookieName,origin,false,now);
   return found&&found.session.expires-now<=SESSION_MS-RENEW_MS?found.session:undefined;
  };
  if(!due())return;
  return this.mutate(()=>{
   const session=due();
   if(!session)return;
   session.expires=now+SESSION_MS;
   this.save(now);
   return cookieKey(request,cookieName);
  });
 }
 signOut(request:Pick<IncomingMessage,"headers">,cookieName:string,origin:string):boolean{
  return this.mutate(()=>{
   const found=this.session(request,cookieName,origin,true);
   if(!found)return false;
   this.sessions.delete(found.id);
   this.save();
   return true;
  });
 }
}
/**
 * Whether an owner session ended in the window and none is left: the owner's devices are signed out until they open a fresh link.
 * Reads the session file without changing it (expired entries stay there until the next sign-in rewrites it).
 */
export function expiredDashboardSessions(directory:string,since:number,now:number):boolean{
 try{
  const value=JSON.parse(readFileSync(sessionFile(directory),'utf8')) as Record<string,StoredSession>;
  const expiries=Object.values(value).map(item=>Number(item?.expires)).filter(Number.isFinite);
  return expiries.length>0&&expiries.every(end=>end<=now)&&expiries.some(end=>end>=since);
 }catch{return false;}
}
/** Signs out every device of this state. */
export function revokeSessions(directory:string):void{
 if(!lstatSync(directory,{throwIfNoEntry:false}))return;
 const file=sessionFile(directory);
 withSessionMutation(file,()=>rmSync(file,{force:true}));
}
export const sessionCookie=(name:string,credential:string,secure:boolean,maxAge=SESSION_MS/1000)=>
 `${name}=${credential}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure?"; Secure":""}`;

/** The Tailscale identity Tailscale Serve adds for a tailnet user, trusted only from the loopback proxy on a configured origin. */
export function tailscaleOwner(request:Pick<IncomingMessage,"headers"|"socket">,addressed:string,config:{origins:readonly string[];tailscaleUsers:readonly string[]}):boolean{
 const login=request.headers["tailscale-user-login"];
 return typeof login==="string"&&!!login&&config.tailscaleUsers.some(user=>user.toLowerCase()===login.toLowerCase())
  &&config.origins.includes(addressed)&&["127.0.0.1","::1","::ffff:127.0.0.1"].includes(request.socket.remoteAddress??"")
  &&(request.headers.origin===undefined||request.headers.origin===addressed);
}

const FORWARDED=['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-real-ip','tailscale-user-login'];
type DashboardRequest = Pick<IncomingMessage,'headers'>&{socket:Pick<IncomingMessage['socket'],'remoteAddress'>};
/** Direct local request: a loopback peer and no proxy in between (tailscale serve adds forwarding headers). */
export function fromLoopback(request:DashboardRequest):boolean{
 const address=request.socket.remoteAddress??'';
 const origin=request.headers.origin;
 return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address)&&!FORWARDED.some(name=>request.headers[name]!==undefined)
  && loopbackHost(request.headers.host??'') && (origin===undefined||loopbackOrigin(origin));
}

/**
 * Sign in from the Factory machine's own browser (#903): a loopback socket with no proxy header, the per-install owner
 * origin as Host (a rebinding page keeps its own Host) and an Origin that is absent or that same origin.
 * Never true for a configured external origin, whatever proxy carries it.
 */
export function localSignInAllowed(request:DashboardRequest,addressed:string,localOwnerOrigin:string):boolean{
 return addressed===localOwnerOrigin&&fromLoopback(request)&&(request.headers.host??'').toLowerCase()===new URL(localOwnerOrigin).host
  &&(request.headers.origin===undefined||request.headers.origin===localOwnerOrigin);
}

const loopbackHost=(host:string)=>/^(?:127\.0\.0\.1|localhost|hf-[a-f0-9]{16}\.localhost|\[::1\])(?::\d+)?$/i.test(host);
function loopbackOrigin(origin:string):boolean{
 try{const url=new URL(origin);return url.origin===origin&&loopbackHost(url.host);}catch{return false;}
}

/**
 * `dashboard` in the global config.json: external origins the page may be served from (for example https://desk.example.com),
 * and the Tailscale logins that sign in through Tailscale Serve without a link.
 */
export function parseDashboardConfig(value:unknown):{origins:string[];tailscaleUsers:string[]}{
 if(value===undefined)return {origins:[],tailscaleUsers:[]};
 const {origins,tailscaleUsers=[]}=(value??{}) as {origins?:unknown;tailscaleUsers?:unknown};
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(key=>key!=="origins"&&key!=="tailscaleUsers")||!Array.isArray(origins))
  throw Error("dashboard must be {\"origins\": [\"https://desk.example.com\"], \"tailscaleUsers\": [\"<login>\"]}");
 if(!Array.isArray(tailscaleUsers)||tailscaleUsers.some(user=>typeof user!=="string"||!/^[^\s@]+@[^\s@]+$/.test(user)))
  throw Error("dashboard.tailscaleUsers: list Tailscale logins such as owner@example.com");
 return {origins:origins.map(origin=>{
  let url:URL;
  try{url=new URL(String(origin));}catch{throw Error(`dashboard.origins: ${String(origin)} is not a URL`);}
  if(!["https:","http:"].includes(url.protocol)||url.origin!==String(origin).replace(/\/$/,""))throw Error(`dashboard.origins: use a bare origin such as https://desk.example.com, not ${String(origin)}`);
  return url.origin;
 }),tailscaleUsers:tailscaleUsers as string[]};
}
export const parseDashboardOrigins=(value:unknown):string[]=>parseDashboardConfig(value).origins;
export function previewDashboardConfig(env:NodeJS.ProcessEnv=process.env){
 const list=(value:string|undefined)=>(value??'').split(',').map(item=>item.trim()).filter(Boolean);
 return parseDashboardConfig({origins:list(env.HF_DASHBOARD_ORIGINS),tailscaleUsers:list(env.HF_DASHBOARD_TAILSCALE_USERS)});
}
export function dashboardConfig(localAppData:string|undefined):{origins:string[];tailscaleUsers:string[]}{
 if(!localAppData)return {origins:[],tailscaleUsers:[]};
 try{return parseDashboardConfig(JSON.parse(readFileSync(globalConfigFile(localAppData),"utf8")).dashboard);}
 catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return {origins:[],tailscaleUsers:[]};throw error;}
}
export function dashboardRequestConfig(localAppData:string|undefined,request:DashboardRequest):ReturnType<typeof dashboardConfig>|undefined{
 try{return dashboardConfig(localAppData);}
 catch{
  // Keep the configuration diagnostic reachable on loopback if the shared file is broken.
  if(fromLoopback(request))return {origins:[],tailscaleUsers:[]};
 }
}
export const dashboardOrigins=(localAppData:string|undefined):string[]=>[
 ...dashboardConfig(localAppData).origins,...(dashboardPreview()?previewDashboardConfig().origins:[]),
];

/** The origin a request addresses: the loopback listener, or one of the configured external origins. */
export function requestOrigin(request:Pick<IncomingMessage,'headers'>,port:number,origins:readonly string[],localOwnerOrigin:string):string|undefined{
 const host=request.headers.host?.toLowerCase()??'';
 if(['127.0.0.1','localhost','[::1]'].some(name=>host===name+':'+port)||new URL(localOwnerOrigin).host===host)return 'http://'+host;
 return origins.find(origin=>new URL(origin).host===host);
}
