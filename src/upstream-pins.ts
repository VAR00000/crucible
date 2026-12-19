import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

export interface ImagePin {repository:string;tag:string;digest:string|null}
export interface UpstreamPins {
 schema:1;
 herdrCore:{version:string;sha256:Record<string,string>};
 temporalCli:{version:string;sha256:Record<string,string>};
 codebaseMemory:{version:string;sha256:Record<string,string>};
 images:{temporalServer:ImagePin;adminTools:ImagePin;ui:ImagePin;postgres:ImagePin};
}
/** What one CI run recorded about the tools it ran with; every field is optional because a runner may lack a CLI. */
export interface TestedWithRecord {node?:string;herdrCore?:string;claude?:string;codex?:string;copilot?:string;os?:string}

export const imageKeys=['temporalServer','adminTools','ui','postgres'] as const;
const sha256Digest=/^sha256:[a-f0-9]{64}$/;

/** The checkout root: the nearest parent of this module that holds upstream.json (the same from src/ and dist/src/). */
export function upstreamPinsPath(from:string=fileURLToPath(import.meta.url)):string{
 for(let directory=dirname(from);;directory=dirname(directory)){
  const candidate=join(directory,'upstream.json');
  if(existsSync(candidate))return candidate;
  if(dirname(directory)===directory)throw Error('upstream.json was not found above '+from);
 }
}

/** Reject anything but exact versions, so a moving tag or "latest" can never enter the pin file. */
export function validateUpstreamPins(value:unknown):UpstreamPins{
 const pins=value as UpstreamPins,problems:string[]=[];
 const version=(name:string,text:unknown)=>{if(typeof text!=='string'||!/^\d+\.\d+\.\d+$/.test(text))problems.push(`${name} must be an exact major.minor.patch version`);};
 const hash=(name:string,text:unknown)=>{if(text!==null&&(typeof text!=='string'||!/^[a-f0-9]{64}$/.test(text)))problems.push(`${name} must be a SHA-256 hex digest or null`);};
 if(pins?.schema!==1)problems.push('schema must be 1');
 version('herdrCore.version',pins?.herdrCore?.version);
 for(const [target,sum] of Object.entries(pins?.herdrCore?.sha256??{}))hash('herdrCore.sha256.'+target,sum);
 version('temporalCli.version',pins?.temporalCli?.version);
 for(const [archive,sum] of Object.entries(pins?.temporalCli?.sha256??{}))hash('temporalCli.sha256.'+archive,sum);
 version('codebaseMemory.version',pins?.codebaseMemory?.version);
 for(const [archive,sum] of Object.entries(pins?.codebaseMemory?.sha256??{}))hash('codebaseMemory.sha256.'+archive,sum);
 for(const key of imageKeys){
  const image=pins?.images?.[key];
  if(!image||typeof image.repository!=='string'||!image.repository)problems.push(`images.${key}.repository is missing`);
  if(typeof image?.tag!=='string'||!/^\d+\.\d+(?:\.\d+)?(?:-[a-z0-9.]+)?$/.test(image.tag))problems.push(`images.${key}.tag must be an exact version tag`);
  if(image?.digest!==null&&!sha256Digest.test(String(image?.digest)))problems.push(`images.${key}.digest must be sha256:<64 hex> or null`);
 }
 if(problems.length)throw Error('upstream.json is invalid: '+problems.join('; '));
 return pins;
}

let cached:UpstreamPins|undefined;
export function readUpstreamPins(path?:string):UpstreamPins{
 if(path)return validateUpstreamPins(JSON.parse(readFileSync(path,'utf8')));
 return cached??=validateUpstreamPins(JSON.parse(readFileSync(upstreamPinsPath(),'utf8')));
}

/** The reference Compose pulls: repository:tag, plus @digest when the pin has one. */
export const imageReference=(image:ImagePin):string=>`${image.repository}:${image.tag}${image.digest?'@'+image.digest:''}`;

const composeLines:Array<[RegExp,(pins:UpstreamPins)=>string]>=[
 [/^(x-temporal-image: &temporal-image )\S+$/m,pins=>imageReference(pins.images.temporalServer)],
 [/^(x-admin-tools-image: &admin-tools-image )\S+$/m,pins=>imageReference(pins.images.adminTools)],
 [/^(\s+image: &postgres-image )\S+$/m,pins=>imageReference(pins.images.postgres)],
 [/^(\s+image: )temporalio\/ui\S*$/m,pins=>imageReference(pins.images.ui)],
];

/** The compose text with its four image lines set from the pins. */
export function syncComposeImages(compose:string,pins:UpstreamPins):string{
 let text=compose;
 for(const [pattern,reference] of composeLines){
  if(!pattern.test(text))throw Error('compose.yaml has no line for '+pattern.source);
  text=text.replace(pattern,(_all,prefix:string)=>prefix+reference(pins));
 }
 return text;
}
export const composeDrift=(compose:string,pins:UpstreamPins):boolean=>syncComposeImages(compose,pins)!==compose;
export function writeSyncedCompose(path:string,pins:UpstreamPins):boolean{
 const before=readFileSync(path,'utf8'),after=syncComposeImages(before,pins);
 if(after!==before)writeFileSync(path,after);
 return after!==before;
}

/** The release-notes "Tested with" section from the pins and, when available, what CI actually ran. */
export function testedWithSection(pins:UpstreamPins,record?:TestedWithRecord):string{
 const lines=[
  '## Tested with','',
  `Pinned: Temporal server ${pins.images.temporalServer.tag}, admin-tools ${pins.images.adminTools.tag}, UI ${pins.images.ui.tag}, PostgreSQL ${pins.images.postgres.tag}; Codebase Memory ${pins.codebaseMemory.version}; Temporal CLI ${pins.temporalCli.version}; Herdr Core ${pins.herdrCore.version}.`,
 ];
 if(record){
  const ran=[['Node',record.node],['Herdr Core',record.herdrCore],['Claude CLI',record.claude],['Codex CLI',record.codex],['Copilot CLI',record.copilot]]
   .filter((entry):entry is [string,string]=>typeof entry[1]==='string'&&entry[1]!=='');
  if(ran.length)lines.push('',`Windows CI ran with${record.os?' ('+record.os+')':''}: ${ran.map(([name,version])=>`${name} ${version}`).join(', ')}.`);
 }
 return lines.join('\n');
}

/** Parse the CI record file, ignoring anything that is not a short plain string. */
export function parseTestedWithRecord(text:string):TestedWithRecord|undefined{
 let value:unknown;try{value=JSON.parse(text);}catch{return;}
 if(!value||typeof value!=='object')return;
 const record:TestedWithRecord={};
 for(const key of ['node','herdrCore','claude','codex','copilot','os'] as const){
  const entry=(value as Record<string,unknown>)[key];
  if(typeof entry==='string'&&entry.length<=120&&!/[\r\n]/.test(entry))record[key]=entry;
 }
 return Object.keys(record).length?record:undefined;
}

const versionParts=(text:string)=>text.split(/[.-]/).map(part=>Number(part)).filter(Number.isFinite);
/** True when `candidate` is a strictly newer dotted numeric version than `current`. */
export function isNewerVersion(current:string,candidate:string):boolean{
 const a=versionParts(current),b=versionParts(candidate);
 for(let index=0;index<Math.max(a.length,b.length);index++){
  const difference=(b[index]??0)-(a[index]??0);
  if(difference)return difference>0;
 }
 return false;
}

/** The newest tag that is a plain release version (optionally with the pinned variant suffix), within the same major when asked. */
export function newestTag(tags:string[],options:{suffix?:string;major?:number}={}):string|undefined{
 const suffix=options.suffix??'';
 const pattern=new RegExp(`^(\\d+)\\.(\\d+)(?:\\.(\\d+))?${suffix.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}$`);
 let best:string|undefined;
 for(const tag of tags){
  const match=pattern.exec(tag);
  if(!match||(options.major!==undefined&&Number(match[1])!==options.major))continue;
  if(best===undefined||isNewerVersion(best,tag))best=tag;
 }
 return best;
}
