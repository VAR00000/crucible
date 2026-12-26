class Unavailable extends Error{}
/** Provider identity of a Git remote; tracker inference reuses it. */
export function remoteIdentity(remote:string){
 const gh=/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/.exec(remote);
 const az=/^git@ssh\.dev\.azure\.com:v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(remote)??/^[^@\s]+@vs-ssh\.visualstudio\.com:v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(remote);
 if(gh)return {provider:'github' as const,owner:gh[1]!,repository:gh[2]!};
 if(az)return {provider:'azure' as const,organization:az[1]!,project:decodeURIComponent(az[2]!),repository:decodeURIComponent(az[3]!)};
 let url:URL;try{url=new URL(remote);}catch{throw new Unavailable('Publication remote/provider is unsupported');}
 const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
 if(url.protocol==='https:'&&url.hostname==='github.com'&&parts.length===2)return {provider:'github' as const,owner:parts[0]!,repository:parts[1]!.replace(/\.git$/,'')};
 const legacy=/^([^.]+)\.visualstudio\.com$/.exec(url.hostname)?.[1];
 if(url.protocol==='https:'&&(url.hostname==='dev.azure.com'||legacy)){
  const organization=legacy??parts.shift();
  if(legacy&&parts[0]?.toLowerCase()==='defaultcollection')parts.shift();
  // Azure DevOps shortens the address of a repository named after its project to /_git/<name>.
  if(parts[0]==='_git')parts.unshift(parts[1]??'');
  if(organization&&parts.length===3&&parts[0]&&parts[1]==='_git')
   return {provider:'azure' as const,organization,project:parts[0],repository:parts[2]!};
 }
 throw new Unavailable('Publication remote/provider is unsupported');
}
