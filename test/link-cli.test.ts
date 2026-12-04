import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
const scriptModule:string='../scripts/link-cli.mjs';
const {linkCli,verifyLinkedCommands}=await import(scriptModule) as {
 linkCli(options:Record<string,unknown>):Promise<string[]>;
 verifyLinkedCommands(prefix:string,root:string,where?:(name:string)=>string[]):string[];
};

const shim=(prefix:string,name:string,pkg:string,entry:string)=>writeFileSync(join(prefix,name+'.cmd'),
 `@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\${pkg}\\dist\\src\\${entry}" %*\r\n`);
function fixture(t:TestContext){
 const base=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-link-cli-')));
 t.after(()=>rmSync(base,{recursive:true,force:true}));
 const root=join(base,'install'),prefix=join(base,'npm');
 mkdirSync(root);mkdirSync(join(prefix,'node_modules'),{recursive:true});
 return {root,prefix};
}
const linked=(f:{root:string;prefix:string})=>{
 symlinkSync(f.root,join(f.prefix,'node_modules','crucible'),'junction');
 shim(f.prefix,'crucible','crucible','cli.js');shim(f.prefix,'herdr-factory','crucible','herdr-factory-alias.js');
};

test('both commands must resolve to this installation through the crucible link',t=>{
 const f=fixture(t);
 assert.match(verifyLinkedCommands(f.prefix,f.root,()=>[]).join('\n'),/crucible is not linked/);
 linked(f);
 const where=(name:string)=>[join(f.prefix,name+'.cmd')];
 assert.deepEqual(verifyLinkedCommands(f.prefix,f.root,where),[]);
 assert.match(verifyLinkedCommands(f.prefix,f.root,name=>[join('C:','elsewhere',name+'.cmd'),join(f.prefix,name+'.cmd')]).join('\n'),/crucible resolves first to .*elsewhere/);
 shim(f.prefix,'herdr-factory','herdr-factory','cli.js');
 assert.match(verifyLinkedCommands(f.prefix,f.root,where).join('\n'),/herdr-factory does not run node_modules\\crucible/);
});

test('link-cli replaces the old herdr-factory link to this installation, links crucible and verifies it',async t=>{
 const f=fixture(t),calls:string[][]=[];
 symlinkSync(f.root,join(f.prefix,'node_modules','herdr-factory'),'junction');
 shim(f.prefix,'herdr-factory','herdr-factory','cli.js');
 const npm=async(args:string[])=>{
  calls.push(args);
  if(args[0]==='rm')rmSync(join(f.prefix,'node_modules','herdr-factory'));
  if(args[0]==='link')linked(f);
 };
 const lines=await linkCli({root:f.root,prefix:f.prefix,npm,where:(name:string)=>[join(f.prefix,name+'.cmd')]});
 assert.deepEqual(calls,[['rm','--global','herdr-factory'],['link']]);
 assert.match(lines.join('\n'),/crucible and herdr-factory run .*install/);
});

test('link-cli leaves a herdr-factory link to another checkout alone and refuses',async t=>{
 const f=fixture(t),other=join(f.prefix,'..','other');mkdirSync(other);
 symlinkSync(other,join(f.prefix,'node_modules','herdr-factory'),'junction');
 await assert.rejects(linkCli({root:f.root,prefix:f.prefix,npm:async()=>{throw Error('not asked');},where:()=>[]}),/herdr-factory is linked to .*other/);
});
