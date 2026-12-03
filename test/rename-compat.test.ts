import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test,type TestContext} from 'node:test';
import {repositoryProjectFile} from '../src/backend-config.ts';
import {projectFileName} from '../src/project.ts';
import {ACCEPTANCE_START,acceptanceBlock,acceptanceHash,acceptanceSection,tickAcceptance} from '../src/tracker.ts';

const root=fileURLToPath(new URL('../',import.meta.url));

function repository(t:TestContext){
 const scratch=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-rename-compat-')));
 t.after(()=>rmSync(scratch,{recursive:true,force:true}));
 const repo=join(scratch,'repo');mkdirSync(repo);
 execFileSync('git',['init','-q','-b','main'],{cwd:repo,windowsHide:true});
 const localAppData=join(scratch,'Local');mkdirSync(localAppData);
 return {repo,localAppData};
}
const cli=(entry:string,cwd:string,localAppData:string,...args:string[])=>spawnSync(process.execPath,['--no-warnings',join(root,'src',entry),...args],
 {cwd,encoding:'utf8',windowsHide:true,env:{...process.env,LOCALAPPDATA:localAppData,HERDR_FACTORY_DASHBOARD:'off',CRUCIBLE_STATE:'',HERDR_FACTORY_STATE:''}});

test('the project file is crucible.json, and herdr-factory.json is still read where it is the only one',t=>{
 const {repo}=repository(t);
 assert.equal(repositoryProjectFile(repo),undefined);
 assert.equal(projectFileName(repo),'crucible.json');
 writeFileSync(join(repo,'herdr-factory.json'),'{"permissions":{"yolo":false}}');
 assert.equal(repositoryProjectFile(repo),join(repo,'herdr-factory.json'));
 assert.equal(projectFileName(repo),'herdr-factory.json');
 writeFileSync(join(repo,'crucible.json'),'{"permissions":{"yolo":true}}');
 assert.equal(repositoryProjectFile(repo),join(repo,'crucible.json'),'crucible.json wins over the old name');
 assert.equal(projectFileName(repo),'crucible.json');
});

test('crucible is the command; herdr-factory still works and prints one deprecation line',t=>{
 const {repo,localAppData}=repository(t);
 writeFileSync(join(repo,'herdr-factory.json'),'{"permissions":{"yolo":false}}');
 const deprecation='herdr-factory is now crucible; use crucible (this alias will be removed).';
 const deprecationLines=(stderr:string)=>stderr.split(/\r?\n/).filter(line=>line===deprecation);
 const current=cli('cli.ts',repo,localAppData,'config');
 assert.equal(current.status,0,current.stderr);
 assert.equal(deprecationLines(current.stderr).length,0,current.stderr);
 const config=JSON.parse(current.stdout);
 assert.equal(config.project,join(repo,'herdr-factory.json'));
 assert.deepEqual(config.permissions.yolo,{value:false,from:'project'});
 assert.equal(config.global,join(localAppData,'crucible','config.json'));
 const alias=cli('herdr-factory-alias.ts',repo,localAppData,'config');
 assert.equal(alias.status,0,alias.stderr);
 assert.equal(deprecationLines(alias.stderr).length,1,alias.stderr);
 assert.deepEqual(JSON.parse(alias.stdout),config);
});

test('the global config is read from the old home until it moves',t=>{
 const {repo,localAppData}=repository(t);
 mkdirSync(join(localAppData,'herdr-factory'));
 writeFileSync(join(localAppData,'herdr-factory','config.json'),'{"version":1,"permissions":{"yolo":false}}');
 const config=JSON.parse(cli('cli.ts',repo,localAppData,'config').stdout);
 assert.equal(config.global,join(localAppData,'herdr-factory','config.json'));
 assert.deepEqual(config.permissions.yolo,{value:false,from:'global'});
});

test('old acceptance markers remain readable and updates require the original section hash',()=>{
 const items=[{text:'a',met:true},{text:'b',met:false}];
 assert.equal(ACCEPTANCE_START,'<!-- crucible:acceptance -->');
 const section=acceptanceSection(['a','b']);
 const fresh=`Intro\n${section}\n\n## Delivery\nFooter`;
 assert.equal(tickAcceptance(fresh,items,acceptanceHash(section)),fresh.replace('- [ ] a','- [x] a'));
 assert.equal(tickAcceptance(fresh,items),undefined);
 const old='Intro\n<!-- herdr-factory:acceptance -->\n## Acceptance\n- [ ] a\n- [x] b\n<!-- /herdr-factory:acceptance -->\nFooter';
 assert.equal(tickAcceptance(old,items),undefined);
 assert.ok(acceptanceBlock(old));
 assert.equal(tickAcceptance('no checklist here',items),undefined);
 assert.equal(tickAcceptance('<!-- herdr-factory:acceptance -->\n- [ ] a\n<!-- /crucible:acceptance -->',items),undefined,'markers do not pair across names');
});

test('a command refuses two separate homes with a message instead of picking one',t=>{
 const {repo,localAppData}=repository(t);
 mkdirSync(join(localAppData,'herdr-factory'));mkdirSync(join(localAppData,'crucible'));
 const run=cli('cli.ts',repo,localAppData,'status');
 assert.equal(run.status,1);
 assert.match(run.stderr,/Both .*crucible and .*herdr-factory exist as separate Factory homes/);
});
