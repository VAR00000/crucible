import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync} from 'node:fs';
const service:string='../deploy/temporal/compose-service.mjs';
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
 const {mkdtempSync,writeFileSync,rmSync,existsSync,readFileSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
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
 const inheritedOnly=await updateAgainst(t,{temporal:{image:'temporalio/server:1.29.0',labels:{'org.opencontainers.image.version':'1.15.12'}},postgres:{image:'postgres:16.11-alpine'}});
 assert.equal(inheritedOnly.result,undefined);assert.equal(inheritedOnly.upRan,true);
 const labelWins=await updateAgainst(t,{temporal:{image:'temporalio/server:latest',labels:{'com.temporal.server.version':'1.35.1'}},postgres:{image:'postgres:16.11-alpine'}});
 assert.match(String(labelWins.result?.message),/1\.35\.1 is newer/);
 const newerMinor=await updateAgainst(t,{temporal:{image:'temporalio/server:1.33.0'},postgres:{image:'postgres:16.17-alpine'}});
 assert.equal(newerMinor.result,undefined);assert.equal(newerMinor.upRan,true);
 const newerPostgres=await updateAgainst(t,{temporal:{image:'temporalio/server:1.33.0'},postgres:{image:'postgres:17.1-alpine'}});
 assert.match(String(newerPostgres.result?.message),/running postgres 17 is newer than the pinned 16;/);assert.equal(newerPostgres.upRan,false);
});
