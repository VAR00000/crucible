import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {parsePermissions,resolvePermissions} from '../src/guard/permissions.ts';
import {describeBackendConfiguration,readBackendConfiguration} from '../src/agents/backend-config.ts';
import {initRepository} from '../src/init.ts';
import {loadProject} from '../src/project/project.ts';
import {projectGitEnvironment} from '../src/platform/project-git-environment.ts';

function fixture(global?:object,project?:object){
 const root=mkdtempSync(join(tmpdir(),'hf-permissions-'));
 mkdirSync(join(root,'herdr-factory'));
 if(global)writeFileSync(join(root,'herdr-factory','config.json'),JSON.stringify(global));
 const file=join(root,'project.json');
 writeFileSync(file,JSON.stringify({id:'p',repo:'.',target:'main',checks:[{name:'t',executable:'node',args:['-v']}],...(project?{permissions:project}:{})}));
 return {root,file,close:()=>rmSync(root,{recursive:true,force:true})};
}

test('yolo is on by default and a project setting wins over the global file, a flag over both',()=>{
 const none=fixture();
 try{assert.deepEqual(resolvePermissions(none.root,none.file).from.yolo,'built-in default');assert.equal(resolvePermissions(none.root,none.file).yolo,true);}
 finally{none.close();}
 const f=fixture({version:1,permissions:{yolo:false,approvalWaitMinutes:10}},{yolo:true,network:['PyPI.org','pypi.org','files.pythonhosted.org']});
 try{
  const project=resolvePermissions(f.root,f.file);
  assert.deepEqual(project,{yolo:true,network:['pypi.org','files.pythonhosted.org'],approvalWaitMinutes:10,
   from:{yolo:'project',network:'project',approvalWaitMinutes:'global'}});
  assert.deepEqual(resolvePermissions(f.root).from.yolo,'global');assert.equal(resolvePermissions(f.root).yolo,false);
  assert.deepEqual([resolvePermissions(f.root,f.file,false).yolo,resolvePermissions(f.root,f.file,false).from.yolo],[false,'--no-yolo']);
  assert.deepEqual([resolvePermissions(f.root,undefined,true).yolo,resolvePermissions(f.root,undefined,true).from.yolo],[true,'--yolo']);
  // A global file that only sets permissions selects no backend, so the built-in default backend stays in force.
  assert.equal(readBackendConfiguration(f.root),undefined);
  const described=describeBackendConfiguration(f.root,f.file);
  assert.deepEqual(described.permissions.yolo,{value:true,from:'project'});
  assert.deepEqual(described.permissions.approvalWaitMinutes,{value:10,from:'global'});
  execFileSync('git',['init','-q','-b','main'],{cwd:f.root,env:projectGitEnvironment(),windowsHide:true});
  assert.deepEqual(loadProject(f.file).permissions,{yolo:true,network:['pypi.org','files.pythonhosted.org']});
 }finally{f.close();}
});

test('invalid permissions are rejected with the field that is wrong',()=>{
 for(const [value,message] of [[{yolo:'yes'},/yolo/],[{network:'pypi.org'},/network/],[{network:['https://pypi.org']},/network/],
  [{approvalWaitMinutes:0},/approvalWaitMinutes/],[{approvalWaitMinutes:1.5},/approvalWaitMinutes/],[{sandbox:'none'},/unsupported/],[[],/object/]] as const)
  assert.throws(()=>parsePermissions(value),message,JSON.stringify(value));
 const f=fixture({version:1,permissions:{yolo:1}});
 try{assert.throws(()=>resolvePermissions(f.root),/Invalid permissions/);}finally{f.close();}
});

test('init records the yolo permission it was given',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-permissions-init-'));
 try{
  writeFileSync(join(root,'.gitconfig'),'[user]\n\tname = Init Test\n\temail = init@example.invalid\n');
  const env={...projectGitEnvironment(),HOME:root,XDG_CONFIG_HOME:root};
  for(const [name,yolo] of [['on',true],['off',false]] as const){
   const repo=join(root,name);
   await initRepository({directory:repo,env,yolo});
   assert.deepEqual(JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8')).permissions,{yolo},name);
   assert.equal(execFileSync('git',['log','-1','--format=%s'],{cwd:repo,env,encoding:'utf8'}).trim(),'Crucible setup: Repository');
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
