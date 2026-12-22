import {resolve} from 'node:path';
import {windowsAdministrators,windowsCreatorOwner,windowsSystem,windowsTrustedInstaller} from './windows-job.ts';

type WindowsAclPath={Path:string;Owner:string|null;Attributes:number;ReparseTag:number;Links:number;Protected:boolean;
  Aces:{Type:number;Flags:number;Qualifier:number;Mask:number;Sid:string}[]|null};
type WindowsAclReport={User:string;Elevated:boolean;Watcher:WindowsAclPath|null;
  Ancestors:(WindowsAclPath|null)[];Files:(WindowsAclPath|null)[]};
const uint32=(value:unknown)=>typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=0xffffffff;
const sid=(value:unknown)=>typeof value==='string'&&/^S-\d+(?:-\d+)+$/.test(value);

export function readWindowsAccess(state:string,output:string,reject:(path:string,reason:string)=>never):WindowsAclReport {
  let report:WindowsAclReport;
  try {report=JSON.parse(output);}
  catch {return reject(state,'The native ACL report contains invalid JSON.');}
  if(!report||!sid(report.User))reject(state,'The native ACL report has a missing or invalid User.');
  if(!Array.isArray(report.Ancestors)||!Array.isArray(report.Files))reject(state,'The native ACL report has missing or invalid Ancestors or Files.');
  for(const entry of [report.Watcher,...report.Ancestors,...report.Files]) {
    if(entry===null)continue;
    if(typeof entry?.Path!=='string'||!entry.Path)reject(state,'The native ACL report has a missing or invalid Path.');
    const path=entry.Path;
    if(entry.Owner!==null&&!sid(entry.Owner))reject(path,'The native ACL report has a missing or invalid Owner.');
    for(const field of ['Attributes','ReparseTag','Links'] as const)
      if(!uint32(entry[field]))reject(path,`The native ACL report has a missing or invalid ${field}.`);
    if(typeof entry.Protected!=='boolean')reject(path,'The native ACL report has a missing or invalid Protected flag.');
    if(entry.Aces===null)continue;
    if(!Array.isArray(entry.Aces))reject(path,'The native ACL report has missing or invalid Aces.');
    for(const ace of entry.Aces) {
      if(!uint32(ace?.Type))reject(path,'The native ACL report has a missing or invalid ACE Type.');
      if(ace.Type!==0&&ace.Type!==1)reject(path,`The ACL contains an unsupported ACE type ${ace.Type}.`);
      if(!uint32(ace.Flags)||ace.Flags>0x1f)reject(path,'The native ACL report has a missing or unsupported ACE Flags value.');
      if(ace.Qualifier!==ace.Type)reject(path,'The native ACL report has a missing or invalid ACE Qualifier.');
      if(!Number.isInteger(ace.Mask)||(ace.Mask|0)!==ace.Mask)reject(path,'The native ACL report has a missing or invalid ACE Mask.');
      if(!sid(ace.Sid))reject(path,'The native ACL report has a missing or invalid ACE Sid.');
    }
  }
  return report;
}

export const nativeAclOptions={encoding:'utf8' as const,windowsHide:true,timeout:15_000};
export const nativeAclPath=(path:string)=>/^[a-z]:\\/i.test(path)&&resolve(path)===path;

export function windowsAclRules(User:string,ownerOnly=false,elevated=false) {
  const trusted=new Set([User,windowsSystem,windowsAdministrators,windowsTrustedInstaller]);
  const pathIsSafe=(path:WindowsAclPath|null,directory:boolean,ancestor=false):path is WindowsAclPath=>{
    const directoryAttribute=0x10,reparsePoint=0x400,nameSurrogate=0x20000000;
    if(!path?.Owner||Boolean(path.Attributes&directoryAttribute)!==directory)return false;
    if(ownerOnly ? path.Owner!==User&&!(elevated&&path.Owner===windowsAdministrators) : !trusted.has(path.Owner))return false;
    return !(path.Attributes&reparsePoint)||ancestor&&path.ReparseTag!==0&&!(path.ReparseTag&nameSurrogate);
  };
  const aclIsSafe=(path:WindowsAclPath,mask:number,childTemplates=false)=>path.Aces?.every(ace=>{
    const inheritOnly=0x08,inherited=0x10,accessAllowed=0;
    if(!childTemplates&&(ace.Flags&inheritOnly))return true;
    if(ace.Qualifier!==accessAllowed||!(ace.Mask&mask))return true;
    if(ownerOnly)return ace.Sid===User;
    return trusted.has(ace.Sid)||ace.Sid===windowsCreatorOwner&&!!(ace.Flags&(inherited|inheritOnly));
  });
  return {pathIsSafe,aclIsSafe};
}
