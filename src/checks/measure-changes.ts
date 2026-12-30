import {posix} from 'node:path';
import {fileAt,repositoryGit} from './affected-checks.ts';
import {azurePipelineFiles} from './ci-check.ts';
import type {MeasureChange} from './measure-verdict.ts';

// Also the failing inputs that proptest and rapid save and try again first (#1173).
const testPath=/(?:^|\/)(?:[Tt]ests?|specs?|__tests__|__snapshots__|e2e|bench(?:es|marks?)?|[^/]+\.Tests?)\/|(?:^|\/)(?:tests?|spec|bench)\.[^/]+$|(?:^|\/)(?:test_[^/]+|conftest)\.py$|(?:[._-](?:[Tt]ests?|spec|bench)|[a-z\d]Tests?)\.[^/]+$|(?:^|\/)(?:proptest-regressions|testdata\/rapid)\/|\.proptest-regressions$/;
const documentPath=/\.(?:md|rst|adoc)$/i;
const settingPath=new RegExp([
  String.raw`(?:^|/)[tj]sconfig[^/]*\.json$`,
  String.raw`\.config\.(?:[cm]?[jt]s|json)$`,
  String.raw`(?:^|/)\.(?:eslint|prettier|stylelint|babel|swc|mocha|nyc|c8|jest|size-limit|coverage|flake8|pylint|golangci|rubocop|codecov|editorconfig|gitlab-ci)[^/]*$`,
  String.raw`(?:^|/)(?:biome\.jsonc?|codecov\.ya?ml|coverage-baseline\.json)$`,
  String.raw`(?:^|/)(?:pyproject|ruff|clippy|rustfmt|Cargo)\.toml$`,
  String.raw`(?:^|/)(?:setup\.cfg|setup\.py|tox\.ini|pytest\.ini|mypy\.ini|noxfile\.py)$`,
  String.raw`(?:^|/)(?:(?:GNU)?[Mm]akefile|[Jj]ustfile|CMakeLists\.txt|pom\.xml|build\.gradle(?:\.kts)?)$`,
  String.raw`\.(?:csproj|fsproj|vbproj|props|targets|runsettings)$`,
  String.raw`^\.github/workflows/|^\.azuredevops/.*\.ya?ml$|(?:^|/)azure-pipelines[^/]*\.ya?ml$`,
  String.raw`^(?:crucible|herdr-factory|\.factory/project)\.json$`,
].join('|'));
/** package.json keys that name, publish or feed the package; every other key can steer a build or a check. */
const packageFacts=new Set(['name','version','description','keywords','author','contributors','license','repository','homepage','bugs','funding','private',
  'dependencies','devDependencies','peerDependencies','peerDependenciesMeta','optionalDependencies','bin','main','module','types','typings','exports','files']);
/** Product code a check may name (`node src/cli.js --self-test`): the ordinary review judges it. */
const sourcePath=/^(?:src|lib|app|cmd|internal|pkg)\//;
const LISTED=30;

const json=(text:string|undefined):Record<string,unknown>|undefined=>{
  try{const value:unknown=JSON.parse((text??'').replace(/^\uFEFF/,''));return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;}
  catch{return;}
};
const record=(value:unknown)=>(value&&typeof value==='object'?value:{}) as Record<string,unknown>;

/** A package.json change counts when it alters an existing script, wraps one with a new pre or post script, or alters a tool's settings. */
function packageSettings(before:string|undefined,after:string|undefined):string|undefined{
  const old=json(before),now=json(after);
  if(!old||!now)return 'changed';
  const scripts=record(now.scripts),existing=record(old.scripts),keys=[
    ...Object.entries(existing).filter(([name,command])=>scripts[name]!==command).map(([name])=>`script "${name}"`),
    ...Object.keys(scripts).filter(name=>!(name in existing)&&/^(?:pre|post)/.test(name)&&name.replace(/^(?:pre|post)/,'') in existing).map(name=>`new script "${name}"`),
    ...[...new Set([...Object.keys(old),...Object.keys(now)])].filter(key=>key!=='scripts'&&!packageFacts.has(key)&&JSON.stringify(old[key])!==JSON.stringify(now[key])),
  ];
  return keys.length?`changed: ${keys.join(', ')}`:undefined;
}

/** The files and folders with `propert` in their name that a property check at the base commit names, such as `properties/*.js` (#1173). */
function propertyTestPlaces(cwd:string,base:string):(path:string)=>boolean{
  const checks=projectSettings(cwd,base)?.checks;
  if(!Array.isArray(checks)||!checks.some(check=>record(check).kind==='property'))return ()=>false;
  const places=[...checkScripts(cwd,base)].flatMap(token=>/^\.\/(?!-).*?propert[^/]*/i.exec('./'+token)?.[0]??[]).map(place=>posix.normalize(place));
  return path=>places.some(place=>{const glob=place.search(/[*?[{]/);return glob<0?path===place||path.startsWith(place+'/'):path.startsWith(place.slice(0,glob));});
}

const projectSettings=(cwd:string,base:string)=>json(fileAt(cwd,base,'crucible.json')??fileAt(cwd,base,'herdr-factory.json')??fileAt(cwd,base,'.factory/project.json'));

/** The repository files that the checks at the base commit run by name, directly or through a package.json script. */
function checkScripts(cwd:string,base:string):Set<string>{
  const commands:string[]=[],collect=(value:unknown):void=>{
    if(Array.isArray(value))value.forEach(collect);
    else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){
      if(key==='executable'&&typeof item==='string')commands.push(item);
      else if(key==='args'&&Array.isArray(item))commands.push(...item.filter((arg):arg is string=>typeof arg==='string'));
      else collect(item);
    }
  };
  const config=projectSettings(cwd,base);
  collect(config);
  const pipelines=azurePipelineFiles(config?.checks);
  const named=new Set(commands);
  for(const [name,command] of Object.entries(record(json(fileAt(cwd,base,'package.json'))?.scripts)))
    if(typeof command==='string'&&(named.has(name)||/build|test|lint|check|type|bench|size|cover|verify|format|ci/i.test(name)))commands.push(command);
  return new Set(commands.flatMap(command=>command.split(/[\s"'`;&|()=,]+/)).filter(Boolean).map(token=>posix.normalize(token.replaceAll('\\','/')))
    .filter(path=>!sourcePath.test(path)).concat(pipelines));
}

const trivial=/^(?:[^\p{L}\p{N}]*|import\b.*|from\b.*|\}? ?from .*|(?:const|let|var) .*\brequire\(.*|using [\w.]+;|\/\/.*|#(?!\[|define\b).*|\/?\*.*)$/u;
/** What switches a test off, or every other test of its file, without taking a line away. */
const skips=new RegExp([String.raw`\.(?:[Ss]kip\w*|only|todo|failing|fails|fixme|xfail|expectedFailure)\b`,String.raw`\b(?:xit|xtest|xdescribe|xcontext|fit|fdescribe|skipTest|GTEST_SKIP)\b`,
  String.raw`@(?:Disabled|Ignore)\w*|#\[(?:ignore|cfg_attr\([^)]*ignore)|\[(?:Ignore|Skip\w*)\b`,String.raw`\b[Ss]kip\s*[:=]`].join('|'));
/** Why a changed test counts: a line went away, or a new line switches tests off. A moved or re-indented line, an import or a comment does not count. */
function weakerTest(diff:string):string|undefined{
  const added=new Map<string,number>(),removed:string[]=[];
  let body=false;
  for(const line of diff.split('\n')){
    if(line.startsWith('@@'))body=true;
    else if(!body){if(/^Binary files /.test(line))return 'changed';}
    else if(line.startsWith('+')){const text=line.slice(1).trim();added.set(text,(added.get(text)??0)+1);}
    else if(line.startsWith('-'))removed.push(line.slice(1).trim());
  }
  const lost=removed.filter(text=>{
    const again=added.get(text)??0;
    if(again)added.set(text,again-1);
    return !again&&!trivial.test(text);
  });
  if(lost.length)return 'lost lines';
  if([...added].some(([text,count])=>count>0&&skips.test(text)))return 'got a line that skips or singles out tests';
}

/**
 * The candidate's changes to what its ticket is judged by. New tests, lines added to a test and new dependencies are ordinary work and
 * are not listed, so most candidates have none.
 */
export function measureChanges(cwd:string,base:string,candidate:string):MeasureChange[]{
  const git=repositoryGit(cwd),options=['--no-ext-diff','--no-textconv','--no-color','--find-renames','-l100','--ignore-submodules=none','--submodule=short'];
  const tokens=git(['diff',...options,'--name-status','-z',base,candidate,'--']).split('\0').filter(Boolean);
  const files:{status:string;path:string;previous?:string}[]=[];
  for(let index=0;index<tokens.length;){
    const status=tokens[index++]![0]!,first=tokens[index++]!;
    files.push(status==='R'||status==='C'?{status,previous:first,path:tokens[index++]!}:{status,path:first});
  }
  const either=(file:typeof files[number],test:(path:string)=>boolean)=>test(file.path)||file.status==='R'&&test(file.previous!);
  const propertyTests=propertyTestPlaces(cwd,base);
  const isTest=(path:string)=>(testPath.test(path)||propertyTests(path))&&!documentPath.test(path);
  const existing=files.filter(file=>file.status!=='A'&&file.status!=='C');
  let parts:string[]|undefined;
  if(existing.some(file=>file.status!=='D'&&either(file,isTest)))
    // Both commands list the same files in the same order. A diff too large to read lists every changed test instead.
    try{parts=git(['diff',...options,'-U0',base,candidate,'--']).split(/^diff --git /m).slice(1);if(parts.length!==files.length)parts=undefined;}catch{/* unread */}
  const scripts=existing.length?checkScripts(cwd,base):new Set<string>();
  const changes=files.flatMap((file,index):MeasureChange[]=>{
    const {status,path,previous}=file,old=status!=='A'&&status!=='C';
    const what=status==='D'?'removed':status==='R'?`renamed from ${previous}`:old?'changed':'added';
    if(posix.basename(path)==='package.json'){
      const settings=!old?undefined:status==='D'?'removed':packageSettings(fileAt(cwd,base,previous??path),fileAt(cwd,candidate,path));
      return settings?[{path,what:settings}]:[];
    }
    if(either(file,name=>settingPath.test(name)))return [{path,what:`setting ${what}`}];
    if(!old)return [];
    if(either(file,isTest)){
      if(status!=='M')return [{path,what:`test or benchmark ${what}`}];
      const weaker=parts?weakerTest(parts[index]!):'changed';
      return weaker?[{path,what:`existing test or benchmark ${weaker}`}]:[];
    }
    return either(file,name=>scripts.has(name))?[{path,what:`script that a check runs ${what}`}]:[];
  });
  if(changes.length<=LISTED)return changes;
  const folders=new Map<string,MeasureChange[]>();
  for(const change of changes){const folder=posix.dirname(change.path);folders.set(folder,[...folders.get(folder)??[],change]);}
  return [...folders].flatMap(([folder,items])=>folder==='.'||items.length<3?items:[{path:folder+'/',what:`${items.length} files: ${[...new Set(items.map(item=>item.what))].slice(0,4).join('; ')}`}]);
}
