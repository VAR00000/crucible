interface PublicScanHit {path:string;line:number;rule:string;source:string}
interface PublicScanEntry {bytes:Buffer;link?:boolean}
export const publishExcludeFile:string;
export const publicScanAllowlistFile:string;
export function parsePublishExclusions(content?:string):string[];
export function isPublishedPath(path:string,exclusions:string[]):boolean;
export function publicDenylistPath():string;
export function loadPublicDenylist(options?:{required?:boolean;path?:string}):string[];
export function reportHits(hits:PublicScanHit[]):void;
export function createPublicScan(root:string,exclusions?:string[],
  readEntry?:(path:string)=>PublicScanEntry|undefined,denylist?:string[],
  options?:{strictPrivate?:boolean;allowlist?:PublicScanEntry|null;secretsOnly?:boolean}):{
    scanText(path:string,content:string):PublicScanHit[];
    scanFiles(paths:string[]):PublicScanHit[];
  };
