// Upstream pins (upstream.json): `check` lists pins with newer upstream versions (report only, changes nothing),
// `sync` rewrites deploy/temporal/compose.yaml from the pins (`sync --check` only reports drift),
// `record <file>` writes the versions this machine actually runs, for the CI "Tested with" record.
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {latestReleaseVersion} from '../src/project/github-release.ts';
import {composeDrift,imageKeys,isNewerVersion,newestTag,readUpstreamPins,writeSyncedCompose} from '../src/platform/upstream-pins.ts';

const composePath=fileURLToPath(new URL('../deploy/temporal/compose.yaml',import.meta.url));
const timeout=20000;

async function json(url){
 const response=await fetch(url,{signal:AbortSignal.timeout(timeout)});
 if(!response.ok)throw Error(`${url} answered ${response.status}`);
 return response.json();
}
async function dockerTags(repository){
 const name=repository.includes('/')?repository:'library/'+repository;
 const tags=[];
 for(let url=`https://registry.hub.docker.com/v2/repositories/${name}/tags?page_size=100&ordering=last_updated`,page=0;url&&page<5;page++){
  const body=await json(url);tags.push(...body.results.map(entry=>entry.name));url=body.next;
 }
 return tags;
}

/** One line per pin whose upstream has a newer version; an unreachable source is reported, never guessed. */
export async function checkUpstream(pins=readUpstreamPins()){
 const lines=[],problems=[];
 const compare=(name,current,latest)=>{if(isNewerVersion(current,latest))lines.push(`${name}: ${current} -> ${latest}`);};
 const attempt=async(name,action)=>{try{await action();}catch(error){problems.push(`${name}: could not check (${error?.message??error})`);}};
 await attempt('Herdr Core',async()=>compare('Herdr Core',pins.herdrCore.version,(await json('https://releases.herdr.dev/core/latest.json')).version));
 await attempt('Temporal CLI',async()=>compare('Temporal CLI',pins.temporalCli.version,await latestReleaseVersion('https://github.com/temporalio/cli/releases')));
 await attempt('Codebase Memory',async()=>compare('Codebase Memory',pins.codebaseMemory.version,await latestReleaseVersion('https://github.com/DeusData/codebase-memory-mcp/releases')));
 for(const key of imageKeys){
  const image=pins.images[key];
  await attempt(`${image.repository}`,async()=>{
   const suffix=/^\d+\.\d+(?:\.\d+)?(-.+)$/.exec(image.tag)?.[1]??'';
   // PostgreSQL stays inside its major: a major upgrade needs a manual data migration.
   const latest=newestTag(await dockerTags(image.repository),{suffix,...(key==='postgres'?{major:Number(image.tag.split('.')[0])}:{})});
   if(latest)compare(image.repository,image.tag,latest);
  });
 }
 return {lines,problems};
}

/** Per-platform archive hashes the pins name, against the archives the installers download; a missing entry falls back to the release checksums.txt. */
export function missingArchiveHashes(pins=readUpstreamPins()){
 const expected={
  codebaseMemory:['codebase-memory-mcp-windows-amd64.zip','codebase-memory-mcp-windows-arm64.zip','codebase-memory-mcp-linux-amd64-portable.tar.gz','codebase-memory-mcp-linux-arm64-portable.tar.gz'],
  temporalCli:['windows_amd64.zip','windows_arm64.zip','linux_amd64.tar.gz','linux_arm64.tar.gz'].map(suffix=>`temporal_cli_${pins.temporalCli.version}_${suffix}`),
 };
 return Object.entries(expected).flatMap(([name,archives])=>archives.filter(archive=>!pins[name].sha256?.[archive]).map(archive=>`${name}.sha256 has no entry for ${archive}`));
}

function version(command,args=['--version']){
 try{return execFileSync(command,args,{encoding:'utf8',timeout:15000,windowsHide:true,shell:process.platform==='win32'&&!/\.exe$/i.test(command)}).trim().split(/\r?\n/)[0];}
 catch{return undefined;}
}
/** The versions this machine runs. A CLI that is not installed is left out. */
export function testedWithRecord(){
 const record={node:process.version.replace(/^v/,''),os:`${os.type()} ${os.release()}`};
 const herdr=process.env.HERDR_CORE_PATH??'';
 const core=version(herdr||'herdr-core')??undefined;
 if(core)record.herdrCore=core;
 for(const name of ['claude','codex','copilot']){const found=version(name);if(found)record[name]=found;}
 return record;
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
 const [command,argument]=process.argv.slice(2);
 if(command==='check'){
  const {lines,problems}=await checkUpstream();
  console.log(lines.length?'Newer upstream versions (report only):\n'+lines.map(line=>'  '+line).join('\n'):problems.length?'No newer version among the pins that could be checked.':'Every pin is current.');
  for(const problem of problems)console.log('  '+problem);
  const missing=missingArchiveHashes();
  if(missing.length)console.log('Pinned archive hashes missing (the release checksums.txt is relied on instead):\n'+missing.map(line=>'  '+line).join('\n'));
  console.log('Not covered here: Node, Claude/Codex/Copilot CLIs, Pocock skills, the Claude price table (see "Weekly upstream bump" in the repository rules).');
 }else if(command==='sync'){
  const pins=readUpstreamPins();
  if(argument==='--check'){
   if(composeDrift(readFileSync(composePath,'utf8'),pins)){console.error('deploy/temporal/compose.yaml differs from upstream.json. Run npm run upstream:sync.');process.exitCode=1;}
   else console.log('compose.yaml matches upstream.json.');
  }else console.log(writeSyncedCompose(composePath,pins)?'compose.yaml updated from upstream.json.':'compose.yaml already matches upstream.json.');
 }else if(command==='record'){
  if(!argument)throw Error('Usage: node scripts/upstream.mjs record <file>');
  const record=testedWithRecord();
  writeFileSync(argument,JSON.stringify(record,null,2)+'\n');
  console.log(JSON.stringify(record));
 }else{console.error('Usage: node scripts/upstream.mjs check | sync [--check] | record <file>');process.exitCode=2;}
}
