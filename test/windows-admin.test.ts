import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,lstatSync,mkdtempSync,readFileSync,readlinkSync,rmSync,statSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {installLinuxHerdrCore,offerHerdrCore,offerTemporalCli,parseWhoami,temporalCliPath,windowsAdmin as admin} from '../src/install/windows-admin.ts';
import type {Row} from '../src/install/installer.ts';

const standard='"BUILTIN\\Users","Alias","S-1-5-32-545","Mandatory group"\n"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192","Mandatory group"\n';
const elevated='"BUILTIN\\Administrators","Alias","S-1-5-32-544","Owner"\n"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288","Mandatory group"\n';
const dockerGroup='"PC\\docker-users","Alias","S-1-5-21-1-1001","Mandatory group"\n';
const env={LOCALAPPDATA:'/tmp/la'};
const filtered='"BUILTIN\\Administrators","Alias","S-1-5-32-544","Group used for deny only"\n'+standard;
const make=()=>{const printed:string[]=[],asked:string[]=[];return {printed,asked,system:{platform:'win32' as NodeJS.Platform,env:{...env} as NodeJS.ProcessEnv,
 accountName:()=>'sam',print:(line:string)=>{printed.push(line);},ask:async(question:string)=>{asked.push(question);return 'yes';},run:(_command:string,_args:string[])=>({ok:false,text:''} as {ok:boolean;text?:string})}};};
/** windowsAdmin reads the token through system.run('whoami.exe'), so each case hands the system its whoami output. */
const windowsAdmin=(system:ReturnType<typeof make>['system'],rows:Row[],text:string)=>{
 const calls:string[][]=[];
 return admin({...system,run:(command,args)=>{calls.push([command,...args]);return command==='whoami.exe'?{ok:true,text:args.length?text:'CORP\\SAM\r\n'}:{ok:false,text:''};}},rows);
};
const row=(name:string,ok:boolean,note='n',required=true):Row=>({name,ok,note,required});

test('whoami output tells elevation and docker-users',()=>{
 assert.deepEqual(parseWhoami(standard),{known:true,elevated:false,dockerUsers:false,administrator:false});
 assert.deepEqual(parseWhoami(elevated+dockerGroup),{known:true,elevated:true,dockerUsers:true,administrator:true});
 assert.equal(parseWhoami('').known,false);
});

test('a standard user gets requests for IT, an elevated user only the INFO row, other platforms nothing',()=>{
 const rows=[row('Git',false),row('GitHub CLI',false),row('Docker',true),row('Docker Compose',true),row('Docker engine',false,'Start Docker.'),
  row('Git and Windows long paths',false,'Run reg add LongPathsEnabled')];
 const {system}=make();
 const out=windowsAdmin(system,rows,standard);
 const info=out.at(-1)!;
 assert.equal(info.info,true);
 assert.match(info.note,/CORP\\sam is a standard user \(not elevated\)/);
 const details=info.details!.join('\n');
 assert.match(details,/add CORP\\sam to docker-users/);
 assert.match(details,/LongPathsEnabled/);
 assert.match(details,/Only for me/);
 assert.match(details,/github\.com\/cli\/cli\/releases/);
 assert.match(out.find(item=>item.name==='Docker engine')!.note,/^Ask an administrator to add CORP\\sam to the docker-users group.*Start Docker\.$/);
 assert.equal(windowsAdmin(system,rows,standard+dockerGroup).at(-1)!.details!.some(line=>/docker-users/.test(line)),false);
 const admin=windowsAdmin(system,rows,elevated);
 assert.equal(admin.length,rows.length+1);
 assert.deepEqual(admin.slice(0,-1),rows);
 assert.match(admin.at(-1)!.note,/elevated/);
 assert.equal(windowsAdmin({...system,platform:'linux'},rows,standard),rows);
});

test('a UAC-filtered administrator is told to rerun elevated and gets no list for IT',()=>{
 const rows=[row('Git',false),row('Docker',false)];
 const info=windowsAdmin(make().system,rows,filtered).at(-1)!;
 assert.match(info.note,/CORP\\sam is an administrator, not elevated: rerun setup from an elevated terminal to fix the admin items yourself/);
 assert.equal(info.details,undefined);
});

test('DOCKER_HOST (the WSL2 engine route) skips the docker-users hint',()=>{
 const rows=[row('Docker',true),row('Docker Compose',true),row('Docker engine',false,'Start Docker.')];
 const {system}=make();
 system.env.DOCKER_HOST='tcp://localhost:2375';
 const out=windowsAdmin(system,rows,standard);
 assert.equal(out.at(-1)!.details!.length,0);
 assert.equal(out.find(item=>item.name==='Docker engine')!.note,'Start Docker.');
});

test('whoami goes through system.run and an empty or failed answer adds nothing',()=>{
 const rows=[row('Git',false)],{system}=make(),calls:string[][]=[];
 const out=admin({...system,run:(command,args)=>{calls.push([command,...args]);return {ok:true,text:''};}},rows);
 assert.deepEqual(calls,[['whoami.exe','/groups','/fo','csv','/nh']]);
 assert.equal(out,rows);
 assert.equal(admin({...system,run:()=>{throw Error('no whoami');}},rows),rows);
 assert.equal(admin({...system,run:()=>({ok:false,text:standard})},rows),rows);
});

test('the account row keeps letters that whoami damages, and a missing name or domain does not break it',()=>{
 const note=(accountName:()=>string,said:{ok:boolean;text?:string})=>admin({...make().system,accountName,run:(_command,args)=>args.length?{ok:true,text:standard}:said},[]).at(-1)!.note;
 assert.match(note(()=>'Jürgen',{ok:true,text:'corp\\j\uFFFDrgen'}),/^corp\\Jürgen is a standard user/);
 assert.match(note(()=>'sam',{ok:true,text:'b\uFFFDro\\sam'}),/^sam is a standard user/);
 assert.match(note(()=>'sam',{ok:false,text:'CORP\\sam'}),/^sam is a standard user/);
 assert.match(note(()=>{throw Error('no such user');},{ok:true,text:'corp\\sam'}),/^this Windows account is a standard user/);
});

test('missing Docker asks IT and names the no-Docker route; a bundled-off Docker row stays quiet',()=>{
 const {system}=make();
 const missing=windowsAdmin(system,[row('Docker',false),row('Docker Compose',false),row('Docker engine',false)],standard).at(-1)!;
 assert.match(missing.details!.join('\n'),/install Docker Desktop.*docker-users[\s\S]*temporal server start-dev/);
 assert.equal(windowsAdmin(system,[row('Docker',false,'n',false)],standard).at(-1)!.details!.length,0);
});

test('Herdr Core install prompts, honors no, --yes and --dry-run',async()=>{
 const installed:string[]=[],deps={path:'/tmp/nonexistent-herdr/hc.exe',install:async(directory:string)=>{installed.push(directory);return 'updated';}};
 let m=make();
 await offerHerdrCore(m.system,{ask:true},deps);
 assert.match(m.asked[0]!,/^Install Herdr Core \d+\.\d+\.\d+ for this Windows account into \/tmp\/nonexistent-herdr\? \[no\]$/);
 assert.deepEqual(installed,['/tmp/nonexistent-herdr']);
 m=make();m.system.ask=async()=>'';
 await offerHerdrCore(m.system,{ask:true},deps);
 assert.equal(installed.length,1);
 m=make();
 await offerHerdrCore(m.system,{yes:true},deps);
 assert.equal(installed.length,2);assert.deepEqual(m.asked,[]);
 m=make();
 await offerHerdrCore(m.system,{dry:true,yes:true,ask:true},deps);
 assert.equal(installed.length,2);assert.match(m.printed[0]!,/^Would offer to install Herdr Core/);
 m=make();m.system.env.HERDR_CORE_PATH='/x';
 await offerHerdrCore(m.system,{yes:true},deps);
 m=make();m.system.run=()=>({ok:true});
 await offerHerdrCore(m.system,{yes:true},deps);
 await offerHerdrCore({...make().system,platform:'darwin'},{yes:true},deps);
 assert.equal(installed.length,2);
});

test('Temporal CLI is offered only for a loopback existing server and prints the start command',async()=>{
 const installed:string[]=[];
 const install=async(exe:string)=>{installed.push(exe);};
 let m=make();
 await offerTemporalCli(m.system,{address:'localhost:7240',namespace:'default'},'/state',{yes:true},install);
 assert.equal(installed.length,1);
 assert.match(m.printed[0]!,/server start-dev --port 7240 --namespace default --db-filename ".*temporal-dev\.db"/);
 m=make();
 await offerTemporalCli(m.system,{address:'temporal.corp:7233',namespace:'default'},'/state',{yes:true},install);
 assert.equal(installed.length,1);assert.deepEqual(m.printed,[]);
 m=make();m.system.ask=async()=>'no';
 await offerTemporalCli(m.system,{address:'127.0.0.1:7233',namespace:'default'},'/state',{ask:true},install);
 assert.equal(installed.length,1);assert.deepEqual(m.printed,[]);
 m=make();
 await offerTemporalCli(m.system,{address:'127.0.0.1:7233',namespace:'default'},'/state',{dry:true,yes:true},install);
 assert.equal(installed.length,1);assert.match(m.printed[0]!,/^Would offer to install Temporal CLI/);
});

test('Linux offers Herdr Core and the Temporal CLI for this user, in Linux words',async()=>{
 const installed:string[]=[],deps={path:'/tmp/nonexistent-herdr/herdr-core',install:async(directory:string)=>{installed.push(directory);return 'updated';}};
 let m=make();m.system.platform='linux';
 await offerHerdrCore(m.system,{ask:true},deps);
 assert.match(m.asked[0]!,/^Install Herdr Core \d+\.\d+\.\d+ for your user into \/tmp\/nonexistent-herdr\? \[no\]$/);
 assert.deepEqual(installed,['/tmp/nonexistent-herdr']);
 m=make();m.system.platform='linux';
 await offerTemporalCli(m.system,{address:'127.0.0.1:7240',namespace:'default'},'/state',{yes:true},async exe=>{installed.push(exe);});
 assert.equal(installed[1],temporalCliPath(m.system.env,'linux'));
 assert.match(installed[1]!,/temporal-cli[\\/]temporal$/);
 assert.match(m.printed[0]!,/server start-dev --port 7240/);
 assert.doesNotMatch(m.printed.join(),/Windows|\.exe/);
});

test('installing Herdr Core on Linux adds only its own file and never replaces one',{skip:process.platform==='win32'&&'a Linux file layout with symlinks'},async t=>{
 const base=mkdtempSync(join(tmpdir(),'crucible-herdr-linux-'));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const bin=join(base,'bin');
 mkdirSync(bin);
 writeFileSync(join(bin,'other-program'),'kept');
 const download=async(directory:string)=>{mkdirSync(directory,{recursive:true});writeFileSync(join(directory,'hc'),'core');return 'updated';};
 assert.equal(await installLinuxHerdrCore(bin,{},download),'updated');
 assert.equal(readFileSync(join(bin,'herdr-core'),'utf8'),'core');
 assert.equal(statSync(join(bin,'herdr-core')).mode&0o777,0o755);
 assert.equal(readlinkSync(join(bin,'hc')),'herdr-core');
 assert.equal(readFileSync(join(bin,'other-program'),'utf8'),'kept');
 writeFileSync(join(bin,'herdr-core'),'mine');
 await assert.rejects(installLinuxHerdrCore(bin,{},download),/EEXIST/);
 assert.equal(readFileSync(join(bin,'herdr-core'),'utf8'),'mine');
 assert.ok(existsSync(join(bin,'hc'))&&lstatSync(join(bin,'hc')).isSymbolicLink());
});
