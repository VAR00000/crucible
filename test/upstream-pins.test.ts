import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {test} from 'node:test';
import {pinnedHerdrCore} from '../src/agents/herdr-core-fixture.ts';
import {composeDrift,imageReference,isNewerVersion,newestTag,parseTestedWithRecord,readUpstreamPins,syncComposeImages,testedWithSection,validateUpstreamPins} from '../src/platform/upstream-pins.ts';

const root=new URL('..',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1');
const pins=readUpstreamPins();
const compose=readFileSync(join(root,'deploy','temporal','compose.yaml'),'utf8');

test('the pin file holds exact versions and rejects moving tags',()=>{
 assert.equal(pins.herdrCore.version,'0.1.23');
 assert.equal(pins.temporalCli.version,'1.10.0');
 for(const key of ['temporalServer','adminTools','ui','postgres'] as const)assert.match(pins.images[key].tag,/^\d+\.\d+\.\d+(-[a-z]+)?$|^\d+\.\d+-alpine$/);
 const moving=structuredClone(pins);moving.images.ui.tag='latest';
 assert.throws(()=>validateUpstreamPins(moving),/images\.ui\.tag/);
 const major=structuredClone(pins);major.images.temporalServer.tag='1';
 assert.throws(()=>validateUpstreamPins(major),/temporalServer\.tag/);
 const loose=structuredClone(pins);loose.codebaseMemory.version='latest';
 assert.throws(()=>validateUpstreamPins(loose),/codebaseMemory\.version/);
});

test('the Herdr Core fixture reads its version and checksums from the pin file',()=>{
 assert.deepEqual(pinnedHerdrCore,pins.herdrCore);
});

test('compose.yaml images equal the pin file, with no moving tag',()=>{
 assert.equal(composeDrift(compose,pins),false,'run npm run upstream:sync');
 for(const reference of Object.values(pins.images).map(imageReference))assert.ok(compose.includes(reference),reference);
 assert.doesNotMatch(compose,/image:[^\n]*:(latest|\d+)(@|\s*$)/m);
 for(const line of compose.split('\n').filter(line=>/\bimage: (?!\*)/.test(line)))assert.match(line,/:\d+\.\d+[^@\s]*@sha256:[a-f0-9]{64}$/,line);
});

test('a compose image that drifts from the pin file is detected and syncing repairs it',()=>{
 const drifted=compose.replace(imageReference(pins.images.ui),'temporalio/ui:latest');
 assert.equal(composeDrift(drifted,pins),true);
 assert.equal(syncComposeImages(drifted,pins),compose);
 const bumped=structuredClone(pins);bumped.images.postgres={repository:'postgres',tag:'16.99-alpine',digest:null};
 assert.match(syncComposeImages(compose,bumped),/&postgres-image postgres:16\.99-alpine\n/);
});

test('CI reads the pins: ci.yml keeps no second Temporal CLI version',()=>{
 const workflow=readFileSync(join(root,'.github','workflows','ci.yml'),'utf8');
 // The CI export uses main's older ci.yml until publication, which still sets the matching value itself.
 for(const match of workflow.matchAll(/HERDR_TEMPORAL_CLI_VERSION:\s*'([^']+)'/g))assert.equal(match[1],pins.temporalCli.version);
 if(workflow.includes('upstream.mjs record'))assert.match(workflow,/name:\s*tested-with/);
});

test('the update script resolves no latest release',()=>{
 const update=readFileSync(join(root,'scripts','update.mjs'),'utf8');
 assert.doesNotMatch(update,/latestReleaseVersion/);
 const memory=readFileSync(join(root,'src','memory','codebase-memory.ts'),'utf8');
 assert.doesNotMatch(memory,/latestReleaseVersion/);
});

test('update:skills never moves the skills back to an older release unless the commit is named',t=>{
 const scratch=mkdtempSync(join(tmpdir(),'hf-skills-pin-'));t.after(()=>rmSync(scratch,{recursive:true,force:true}));
 const upstream=join(scratch,'upstream'),checkout=join(scratch,'checkout'),vendor=join(checkout,'skills/third-party/matt-pocock');
 const git=(...args:string[])=>execFileSync('git',['-C',upstream,'-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false',...args],{encoding:'utf8',windowsHide:true}).trim();
 const commit=(text:string)=>{writeFileSync(join(upstream,'skills/engineering/tdd/SKILL.md'),text);git('add','.');git('commit','-qm',text.trim());return git('rev-parse','HEAD');};
 mkdirSync(join(upstream,'skills/engineering/tdd'),{recursive:true});git('init','-q','-b','main');writeFileSync(join(upstream,'LICENSE'),'MIT License\n');
 const released=commit('released\n');git('tag','v1.0.0');
 const pinned=commit('pinned\n'),newer=commit('newer\n');
 mkdirSync(vendor,{recursive:true});writeFileSync(join(vendor,'README.md'),`Pinned at ${pinned}\n`);
 const manifest=join(vendor,'bundle.json'),pin=()=>JSON.parse(readFileSync(manifest,'utf8')).revision;
 writeFileSync(manifest,JSON.stringify({revision:pinned,upstream:{root:'skills',catalogDepth:2},license:'',readme:'',skills:{tdd:[]}}));
 // The latest release is v1.0.0 and the upstream repository is the local one, so nothing here reaches the network.
 const offline=join(scratch,'offline.mjs');
 writeFileSync(offline,"globalThis.fetch=async()=>new Response(null,{status:302,headers:{location:'https://github.com/mattpocock/skills/releases/tag/v1.0.0'}});");
 const update=(...args:string[])=>execFileSync(process.execPath,['--import',pathToFileURL(offline).href,join(root,'scripts/update-pocock-skills.mjs'),...args,'--root',checkout],{encoding:'utf8',windowsHide:true,
  env:{...process.env,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:`url.${pathToFileURL(upstream).href}.insteadOf`,GIT_CONFIG_VALUE_0:'https://github.com/mattpocock/skills'}});
 assert.match(update(),/already includes the latest release v1\.0\.0/);assert.equal(pin(),pinned);
 update('main');assert.equal(pin(),newer);assert.equal(readFileSync(join(vendor,'tdd/SKILL.md'),'utf8'),'newer\n');
 update('v1.0.0');assert.equal(pin(),released,'a named release is a deliberate move');
 git('tag','-f','v1.0.0',newer);update();assert.equal(pin(),newer,'a newer latest release still moves the pin');
});

test('Tested with lists the pins and, when present, what CI ran',()=>{
 const plain=testedWithSection(pins);
 assert.match(plain,/^## Tested with/);
 assert.match(plain,/^Pinned: Temporal server 1\.33\.0, admin-tools 1\.33\.0, UI 2\.61\.0, PostgreSQL 16\.16-alpine; Codebase Memory 0\.13\.0; Temporal CLI 1\.10\.0; Herdr Core 0\.1\.23\.$/m);
 assert.doesNotMatch(plain,/CI ran/);
 const ran=testedWithSection(pins,{node:'24.12.0',herdrCore:'herdr-core 0.1.23',claude:'2.1.0',os:'Windows_NT 10'});
 assert.doesNotMatch(ran,/CI ran[^\n]*(Temporal|PostgreSQL|Codebase)/);
 assert.match(ran,/Windows CI ran with \(Windows_NT 10\): Node 24\.12\.0, Herdr Core herdr-core 0\.1\.23, Claude CLI 2\.1\.0\./);
 assert.doesNotMatch(ran,/Codex CLI/);
});

test('the CI record ignores anything that is not a short plain string',()=>{
 assert.deepEqual(parseTestedWithRecord(JSON.stringify({node:'24.12.0',codex:{x:1},claude:'a\nb',extra:'x'})),{node:'24.12.0'});
 assert.equal(parseTestedWithRecord('not json'),undefined);
 assert.equal(parseTestedWithRecord('{}'),undefined);
});

test('version comparison and newest-tag selection for the upstream check',()=>{
 assert.equal(isNewerVersion('1.10.0','1.10.1'),true);
 assert.equal(isNewerVersion('1.10.0','1.9.9'),false);
 assert.equal(isNewerVersion('0.12.1','0.12.1'),false);
 const tags=['latest','1','1.32','1.33.0','1.32.3','1.23.1.1','1.9.0'];
 assert.equal(newestTag(tags),'1.33.0');
 assert.equal(newestTag(['16-alpine','16.16-alpine','17.12-alpine','16.9-alpine','16.16-alpine3.25'],{suffix:'-alpine',major:16}),'16.16-alpine');
});

test('upstream:sync --check reports compose drift and upstream.mjs record writes the running versions',t=>{
 const out=execFileSync(process.execPath,[join(root,'scripts','upstream.mjs'),'sync','--check'],{encoding:'utf8',windowsHide:true});
 assert.match(out,/matches/);
 const scratch=mkdtempSync(join(tmpdir(),'hf-upstream-'));t.after(()=>rmSync(scratch,{recursive:true,force:true}));
 const file=join(scratch,'tested-with.json');
 execFileSync(process.execPath,[join(root,'scripts','upstream.mjs'),'record',file],{encoding:'utf8',windowsHide:true});
 assert.equal(existsSync(file),true);
 const record=parseTestedWithRecord(readFileSync(file,'utf8'));
 assert.equal(record?.node,process.versions.node);
 writeFileSync(file,'{}');
});
