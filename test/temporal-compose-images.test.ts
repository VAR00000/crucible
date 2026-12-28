import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const service:string='../deploy/temporal/compose-service.mjs';
const history:string='../scripts/previous-compose.mjs';
const {previousCompose}=await import(history) as {previousCompose:(root:string,images:string[])=>string|undefined};
const {compatibleImage}=await import(service) as {compatibleImage:(service:string,recorded:string|undefined,configured:string)=>boolean};

test('a retained Temporal volume accepts moving tags but not a PostgreSQL major change',()=>{
 assert.equal(compatibleImage('temporal','temporalio/server:1.32.2','temporalio/server:1'),true);
 assert.equal(compatibleImage('temporal','temporalio/auto-setup:1.29.1','temporalio/server:1'),false);
 assert.equal(compatibleImage('postgres','postgres:16.11-alpine','postgres:16-alpine'),true);
 assert.equal(compatibleImage('postgres','postgres:15-alpine','postgres:16-alpine'),false);
 assert.equal(compatibleImage('postgres',undefined,'postgres:16-alpine'),false);
 const digest='@sha256:'+'a'.repeat(64);
 assert.equal(compatibleImage('temporal','temporalio/server:1.32.2','temporalio/server:1.33.0'+digest),true);
 assert.equal(compatibleImage('temporal','temporalio/server:1.33.0'+digest,'temporalio/auto-setup:1.33.0'+digest),false);
 assert.equal(compatibleImage('postgres','postgres:16-alpine','postgres:16.16-alpine'+digest),true);
 assert.equal(compatibleImage('postgres','postgres:16.16-alpine'+digest,'postgres:17.1-alpine'+digest),false);
 assert.equal(compatibleImage('ui','localhost:5000/temporalio/ui','localhost:5000/temporalio/ui:latest'),true);
});

// A fake `docker` on PATH: existing containers report the given image labels, and `compose up` is recorded.
async function updateAgainst(t:import('node:test').TestContext,running:{temporal:{image:string;labels?:Record<string,string>};postgres:{image:string}}){
 const root=mkdtempSync(join(tmpdir(),'hf-compose-update-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const upLog=join(root,'up.log');
 const script=`#!${process.execPath}
const {appendFileSync}=require('node:fs');const args=process.argv.slice(2),cmd=args.join(' ');
const running=${JSON.stringify(running)};
const config={name:'proj',services:{temporal:{image:'temporalio/server:1.33.0@sha256:'+'a'.repeat(64)},postgres:{image:'postgres:16.16-alpine@sha256:'+'b'.repeat(64)}},volumes:{'temporal-postgres':{name:'proj_temporal-postgres'}}};
if(args.includes('up')){appendFileSync(${JSON.stringify(upLog)},'up\\n');process.exit(0);}
if(args.includes('pull'))process.exit(0);
if(args.includes('config')){process.stdout.write(JSON.stringify(config));process.exit(0);}
if(args.includes('ps')){const service=args[args.length-1];process.stdout.write(service==='temporal'||service==='postgres'?service+'-id\\n':'');process.exit(0);}
if(args.includes('port')){process.stdout.write('127.0.0.1:7233\\n');process.exit(0);}
if(args[0]==='container'&&args[1]==='inspect'){
 const field=args[3].replace('{{json .','').replace('}}',''),id=args[4],data=running[id.replace('-id','')];
 const value=field==='State'?{Running:true,Health:{Status:'healthy'}}:field==='Config'?{Image:data.image,Labels:data.labels??{}}:undefined;
 process.stdout.write(JSON.stringify(value));process.exit(0);
}
process.exit(0);
`;
 const bin=join(root,'bin');require_mkdir(bin);
 // The service runs this script with Node instead of docker (HERDR_TEST_DOCKER_SCRIPT), so a runner's real Docker is never reached.
 writeFileSync(join(bin,'docker.mjs'),script.replace(/^#!.*\n/,'').replace("require('node:fs')","(await import('node:fs'))"));
 const messages:string[]=[];
 const env={...process.env,HERDR_TEST_DOCKER_SCRIPT:join(bin,'docker.mjs'),HERDR_TEMPORAL_DB_PASSWORD:'a'.repeat(64)};
 const {updateTemporalDeployment}=await import(service) as {updateTemporalDeployment:(options:object)=>Promise<void>};
 const result=await updateTemporalDeployment({directory:root,projectName:'proj',env,log:(line:string)=>messages.push(line)}).then(()=>undefined,(error:Error)=>error);
 return {result,upRan:existsSync(upLog)&&readFileSync(upLog,'utf8').includes('up'),messages};
}
function require_mkdir(path:string){mkdirSync(path,{recursive:true});}

test('a Temporal update refuses to downgrade a newer running server or PostgreSQL, and allows an upgrade',async t=>{
 const older=await updateAgainst(t,{temporal:{image:'temporalio/server:1.32.2'},postgres:{image:'postgres:16.11-alpine'}});
 assert.equal(older.result,undefined);assert.equal(older.upRan,true);
 // Older temporalio/server images carry the base image's org.opencontainers.image.version (1.15.x); it is never read.
 const newerServer=await updateAgainst(t,{temporal:{image:'temporalio/server:1.34.0',labels:{'org.opencontainers.image.version':'1.15.12'}},postgres:{image:'postgres:16.11-alpine'}});
 assert.match(String(newerServer.result?.message),/running temporal 1\.34\.0 is newer than the pinned 1\.33\.0; refusing to downgrade/);
 assert.match(String(newerServer.result?.message),/Update Crucible to a release that pins 1\.34\.0 or newer/);assert.equal(newerServer.upRan,false);
 const inheritedOnly=await updateAgainst(t,{temporal:{image:'temporalio/server:1.32.0',labels:{'org.opencontainers.image.version':'1.15.12'}},postgres:{image:'postgres:16.11-alpine'}});
 assert.equal(inheritedOnly.result,undefined);assert.equal(inheritedOnly.upRan,true);
 const skipping=await updateAgainst(t,{temporal:{image:'temporalio/server:1.31.7'},postgres:{image:'postgres:16.11-alpine'}});
 assert.match(String(skipping.result?.message),/1\.31\.7 cannot move straight to 1\.33\.0/);assert.equal(skipping.upRan,false);
 const labelWins=await updateAgainst(t,{temporal:{image:'temporalio/server:latest',labels:{'com.temporal.server.version':'1.35.1'}},postgres:{image:'postgres:16.11-alpine'}});
 assert.match(String(labelWins.result?.message),/1\.35\.1 is newer/);
 const newerMinor=await updateAgainst(t,{temporal:{image:'temporalio/server:1.33.0'},postgres:{image:'postgres:16.17-alpine'}});
 assert.equal(newerMinor.result,undefined);assert.equal(newerMinor.upRan,true);
 const newerPostgres=await updateAgainst(t,{temporal:{image:'temporalio/server:1.33.0'},postgres:{image:'postgres:17.1-alpine'}});
 assert.match(String(newerPostgres.result?.message),/running postgres 17 is newer than the pinned 16;/);assert.equal(newerPostgres.upRan,false);
});

/** Runs the real `npm run update -- temporal` in a checkout that holds setup's record, against a stand-in Docker. */
function updateInstallation(t:import('node:test').TestContext,mode:'bundled'|'existing',temporalProject:string|undefined,{containers=true,password='c'.repeat(64)}={}){
 const root=mkdtempSync(join(tmpdir(),'hf-installed-update-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const repository=fileURLToPath(new URL('..',import.meta.url)),checkout=join(root,'checkout'),state=join(root,'state'),home=join(root,'home');
 for(const directory of [join(checkout,'scripts'),join(checkout,'.factory'),join(state,'temporal'),home])mkdirSync(directory,{recursive:true});
 for(const name of ['update.mjs','previous-compose.mjs'])cpSync(join(repository,'scripts',name),join(checkout,'scripts',name));
 cpSync(join(repository,'deploy'),join(checkout,'deploy'),{recursive:true});
 symlinkSync(join(repository,'src'),join(checkout,'src'),'junction');
 const Q3=mode==='bundled'?{mode,address:'127.0.0.1:7433',namespace:'default',port:7433,uiPort:8433}:{mode,address:'temporal.example:7233',namespace:'default'};
 writeFileSync(join(checkout,'.factory','installation.json'),JSON.stringify({version:1,root:checkout,state,config:join(state,'config.json'),prefix:join(state,'commands'),
  temporalProject,answers:{Q3,Q9:{port:8240}}}));
 const calls=join(root,'calls.jsonl'),docker=join(root,'docker.mjs');
 if(temporalProject)writeFileSync(join(state,'temporal','postgres-password'),password);
 writeFileSync(docker,`
import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2),project=args[args.indexOf('--project-name')+1],{HERDR_TEMPORAL_PORT:port,HERDR_TEMPORAL_UI_PORT:uiPort,HERDR_TEMPORAL_DB_PASSWORD:password}=process.env;
appendFileSync(${JSON.stringify(calls)},JSON.stringify({args,project,port,uiPort,password})+'\\n');
if(args.includes('config'))console.log(JSON.stringify({name:project,services:{temporal:{image:'temporalio/server:1.33.0'},postgres:{image:'postgres:16.16-alpine'}},volumes:{'temporal-postgres':{name:project+'_temporal-postgres'}}}));
else if(args.includes('ps')&&${containers}&&project===${JSON.stringify(temporalProject??'herdr-factory-temporal')})console.log(args.at(-1)+'-id');
else if(args.includes('port'))console.log('127.0.0.1:'+port);
else if(args[0]==='container'&&args[1]==='inspect')console.log(JSON.stringify(args[3].includes('State')?{Running:true,Health:{Status:'healthy'}}:{Image:args[4]==='postgres-id'?'postgres:16.11-alpine':'temporalio/server:1.32.2'}));
`);
 // The credential of another deployment in the owner's environment must not reach this one.
 const run=spawnSync(process.execPath,[join(checkout,'scripts','update.mjs'),'temporal'],{encoding:'utf8',windowsHide:true,
  env:{...process.env,LOCALAPPDATA:home,HERDR_TEST_DOCKER_SCRIPT:docker,HERDR_TEMPORAL_DB_PASSWORD:'d'.repeat(64),HERDR_TEMPORAL_PORT:'7233',HERDR_TEMPORAL_UI_PORT:'8233'}});
 const docked=existsSync(calls)?readFileSync(calls,'utf8').trim().split('\n').map(line=>JSON.parse(line) as {args:string[];project:string;port:string;uiPort:string;password:string}):[];
 return {run,ups:docked.filter(call=>call.args.includes('up')).map(({project,port,uiPort,password})=>({project,port,uiPort,password})),docked,password};
}

test('npm run update moves the Temporal containers that setup created, with their own ports and credential (#1136)',t=>{
 const {run,ups,password}=updateInstallation(t,'bundled','crucible-temporal-0123456789abcdef');
 assert.equal(run.status,0,run.stdout+run.stderr);
 assert.deepEqual(ups,[{project:'crucible-temporal-0123456789abcdef',port:'7433',uiPort:'8433',password}]);
});

test('npm run update fails when the containers that setup recorded are gone (#1136)',t=>{
 const {run,ups}=updateInstallation(t,'bundled','crucible-temporal-0123456789abcdef',{containers:false});
 assert.equal(run.status,1,run.stdout+run.stderr);
 assert.match(run.stderr,/crucible-temporal-0123456789abcdef has no Temporal containers/);
 assert.deepEqual(ups,[]);
});

test('npm run update leaves a Temporal server that Crucible did not start alone (#1136)',t=>{
 const {run,docked}=updateInstallation(t,'existing',undefined);
 assert.equal(run.status,0,run.stdout+run.stderr);
 assert.match(run.stdout,/temporal\.example:7233/);
 assert.deepEqual(docked,[]);
});

// `crucible doctor --fix` records a manual installation as bundled, without a Compose project.
test('npm run update still moves the containers of a manual installation that doctor recorded (#1136)',t=>{
 const {run,ups}=updateInstallation(t,'bundled',undefined);
 assert.equal(run.status,0,run.stdout+run.stderr);
 assert.deepEqual(ups.map(up=>up.project),['herdr-factory-temporal']);
});

test('npm run update touches no container when the password file was changed (#1136)',t=>{
 const {run,docked}=updateInstallation(t,'bundled','crucible-temporal-0123456789abcdef',{password:'c'.repeat(64)+'\n'});
 assert.equal(run.status,1,run.stdout+run.stderr);
 assert.match(run.stderr,/postgres-password/);
 assert.deepEqual(docked,[]);
});

test('a failed update goes back to the compose file that started the running images, also when only one of them changed',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-compose-history-')),file=join(root,'deploy','temporal','compose.yaml');t.after(()=>rmSync(root,{recursive:true,force:true}));
 const git=(...args:string[])=>assert.equal(spawnSync('git',['-c','user.name=t','-c','user.email=t@example.invalid','-c','core.autocrlf=false',...args],{cwd:root}).status,0,args.join(' '));
 mkdirSync(join(root,'deploy','temporal'),{recursive:true});git('init','--quiet');
 const release=(postgres:string,setting:string)=>{
  const text=`server: temporalio/server:1.33.0\npostgres: ${postgres}\nsetting: ${setting}\n`;
  writeFileSync(file,text);git('add','--all');git('commit','--quiet','--message',setting);return text;
 };
 release('postgres:16.16','older');const running=release('postgres:16.16','works');release('postgres:16.17','broken');
 assert.equal(previousCompose(root,['temporalio/server:1.33.0','postgres:16.16']),running);
 assert.equal(previousCompose(root,['temporalio/server:1.32.0','postgres:16.16']),undefined);
});
