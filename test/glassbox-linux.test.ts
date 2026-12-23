import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {findGlassboxExecutable,GlassboxReviewLedger,InstalledGlassboxLauncher,type GlassboxReviewRecord} from '../src/checks/glassbox-review.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';

const posixOnly={skip:process.platform==='win32'&&'Windows installs glassbox.cmd and opens the browser with cmd.exe'};
function scratch(t:TestContext,...names:string[]){
 const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-glassbox-linux-'))),previous=names.map(name=>process.env[name]);
 t.after(()=>{
  rmSync(root,{recursive:true,force:true});
  names.forEach((name,index)=>{if(previous[index]===undefined)delete process.env[name];else process.env[name]=previous[index];});
 });
 return root;
}
const record=(root:string,id:string):GlassboxReviewRecord=>({id,intake:'intake',session:'session',project:'project',repo:root,mode:'working',
 base:'base',head:'head',snapshotId:'snapshot',snapshotDirectory:join(root,'snapshot'),dataDirectory:join(root,'data'),comparisonKey:id,
 status:'starting',revisions:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});

test('the npm-installed glassbox is found on PATH behind folders that cannot be read',posixOnly,t=>{
 const root=scratch(t,'PATH','GLASSBOX_CLI','LOCALAPPDATA'),pkg=join(root,'lib/node_modules/glassbox'),bin=join(root,'bin');
 mkdirSync(join(pkg,'dist'),{recursive:true});mkdirSync(bin);mkdirSync(join(root,'empty'));
 writeFileSync(join(pkg,'package.json'),JSON.stringify({name:'glassbox',version:'1.2.3'}));
 writeFileSync(join(pkg,'dist/cli.js'),'#!/usr/bin/env node\n');
 symlinkSync('../lib/node_modules/glassbox/dist/cli.js',join(bin,'glassbox'));
 delete process.env.GLASSBOX_CLI;process.env.LOCALAPPDATA=root;
 symlinkSync('loop',join(root,'loop'));
 process.env.PATH=[join(root,'loop'),join(root,'empty'),bin].join(':');
 assert.deepEqual(findGlassboxExecutable(),{entrypoint:join(pkg,'dist/cli.js'),version:'1.2.3'});
 process.env.PATH=join(root,'empty');process.env.GLASSBOX_CLI=join(bin,'glassbox');
 assert.equal(findGlassboxExecutable().version,'1.2.3');
 delete process.env.GLASSBOX_CLI;
 assert.throws(findGlassboxExecutable,(error:Error)=>/not found/.test(error.message)&&!/Windows/.test(error.message));
});

test('a retained review opens with xdg-open, and a machine without a desktop is no error',posixOnly,async t=>{
 const root=scratch(t,'PATH','DISPLAY'),log=join(root,'opened'),url='http://localhost:4567/?reviewId=review-1';
 process.env.PATH=root;process.env.DISPLAY=':0';
 await new InstalledGlassboxLauncher().openReview(url);
 writeFileSync(join(root,'xdg-open'),`#!/bin/sh\nprintf %s "$1" > '${log}'\n`);chmodSync(join(root,'xdg-open'),0o755);
 await new InstalledGlassboxLauncher().openReview(url);
 assert.equal(readFileSync(log,'utf8'),url);
});

test('the completion hook reaches its script unchanged through sh',posixOnly,async t=>{
 const root=scratch(t),id=randomUUID(),hookFile=join(root,'hook'),odd=join(root,`it's $HOME \`x\` "y"`);
 mkdirSync(join(root,'snapshot'));mkdirSync(odd);
 const completionScript=join(odd,'completion.ts'),database=join(odd,'factory.sqlite'),entrypoint=join(root,'glassbox.mjs');
 writeFileSync(completionScript,'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
 writeFileSync(entrypoint,`import http from 'node:http';import {writeFileSync} from 'node:fs';
  writeFileSync(${JSON.stringify(hookFile)},process.argv[process.argv.indexOf('--on-complete')+1]);
  const server=http.createServer((request,response)=>{response.setHeader('content-type','application/json');response.end(JSON.stringify([{id:'review'}]));});
  server.listen(0,'127.0.0.1',()=>console.log('Glassbox running at http://localhost:'+server.address().port));setInterval(()=>{},1000);`);
 t.after(()=>{if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);});
 await new InstalledGlassboxLauncher(false).launch({record:record(root,id),resume:false,executable:{entrypoint,version:'fixture'},
  completionScript,database,onProcess:()=>{}});
 const output=execFileSync('sh',['-c',readFileSync(hookFile,'utf8')],{encoding:'utf8',stdio:['ignore','pipe','ignore']});
 assert.deepEqual(JSON.parse(output),[database,id]);
});

test('a completion export in a folder that differs in case is refused',posixOnly,t=>{
 const root=scratch(t),id=randomUUID(),ledger=new GlassboxReviewLedger(join(root,'reviews.sqlite'));
 t.after(()=>ledger.close());
 const value=record(root,id),folder=join(value.snapshotDirectory,'.glassbox');
 mkdirSync(folder,{recursive:true});writeFileSync(join(folder,'review-r1.json'),'{}');ledger.save(value);
 assert.throws(()=>ledger.bindGlassboxId(id,'r1',join(root,'SNAPSHOT','.glassbox','review-r1.json')),/does not match/);
 assert.equal(ledger.bindGlassboxId(id,'r1',join(folder,'review-r1.json')).glassboxId,'r1');
 assert.ok(existsSync(folder));
});
