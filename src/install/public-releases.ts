import {spawn} from 'node:child_process';
import {readFileSync,readdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {distributionRoot} from '../platform/installation-profile.ts';
import {compareReleaseVersions,releaseVersion,type ReleaseChannel} from '../contracts/release-version.ts';

export function releaseRepository(): string {
  const manifest = JSON.parse(readFileSync(join(distributionRoot,'package.json'),'utf8'));
  return new URL(manifest.repository.url).href;
}

async function releaseJson(response:Response):Promise<unknown> {
  const reader = response.body?.getReader();
  const invalid = 'The public release response is invalid.';
  if (!reader) throw Error(invalid);
  const chunks:Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4*1024*1024) throw Error('The public release response is too large.');
      chunks.push(value);
    }
    try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,bytes))); }
    catch { throw Error(invalid); }
  } finally { void reader.cancel().catch(()=>{}); }
}

function rateLimitDelay(headers:Headers):number {
  const now = Date.now();
  const retryAfter = headers.get('retry-after') ?? '';
  const retryMs = /^\d+$/.test(retryAfter) ? Number(retryAfter)*1000 : Date.parse(retryAfter)-now;
  const reset = headers.get('x-ratelimit-reset') ?? '';
  const resetMs = /^\d+$/.test(reset) ? Number(reset)*1000-now : 0;
  return Math.min(60_000,Math.max(0,Number.isNaN(retryMs) ? resetMs : retryMs));
}

/** GitHub's latest endpoint is stable. Canary selection only considers published canary pre-releases. */
export async function latestPublishedRelease(channel: ReleaseChannel, request: typeof fetch = fetch,
  {singleRequest = false} = {}): Promise<string> {
  const path = new URL(releaseRepository()).pathname.replace(/\/$/,'').replace(/\.git$/,'');
  const githubApi = 'https://api.github.com';
  const releasesApi = githubApi+'/repos'+path+'/releases';
  const endpoint = new URL(releasesApi+(channel==='stable'?'/latest':''));
  if (channel === 'canary') endpoint.searchParams.set('per_page','100');
  const token = endpoint.origin === githubApi ? process.env.GH_TOKEN || process.env.GITHUB_TOKEN : undefined;
  const headers = {Accept:'application/vnd.github+json',...(token ? {Authorization:`Bearer ${token}`} : {})};
  const send = async () => {
    try {
      return await request(endpoint,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(singleRequest?1_500:5_000),headers});
    } catch (error) {
      if (!token) throw error;
      // The request carries a token, so only the code of its failure is passed on, never its text.
      const failure = error as {name?: string; cause?: {code?: string}};
      throw Error(`The public ${channel} release check failed (${failure.cause?.code ?? failure.name ?? 'no answer'}).`);
    }
  };
  let retried = false;
  for (let page = 1; ; page++) {
    if (page > 1) endpoint.searchParams.set('page',String(page));
    let response = await send();
    if (!retried && (response.status === 403 || response.status === 429)) {
      retried = true;
      void response.body?.cancel().catch(()=>{});
      const delay = rateLimitDelay(response.headers);
      if (delay > 0) await new Promise<void>(resolve=>setTimeout(resolve,delay));
      response = await send();
    }
    if (!response.ok) {
      void response.body?.cancel().catch(()=>{});
      throw Error(`The public ${channel} release check failed (HTTP ${response.status}).`);
    }
    const body = await releaseJson(response);
    const entries:unknown[] = channel === 'stable' ? [body] : Array.isArray(body) ? body : [];
    const releases = entries.flatMap(entry => {
      if (!entry || typeof entry!=='object' || Array.isArray(entry)) return [];
      const {tag_name,draft,prerelease} = entry as Record<string,unknown>;
      if (typeof tag_name!=='string' || draft!==false || prerelease!==(channel==='canary')) return [];
      const release = releaseVersion(tag_name);
      return release && release.tag === tag_name && release.channel === channel ? [release] : [];
    });
    const newest = releases.sort((a,b) => compareReleaseVersions(b.version,a.version))[0];
    if (newest) return newest.tag;
    if (singleRequest || channel === 'stable' || !/rel="next"/.test(response.headers.get('link') ?? '')) break;
  }
  throw Error(`No published ${channel} release was found.`);
}

export type ReleaseLookup = (channel:ReleaseChannel, singleRequest:boolean)=>Promise<string>;
export const lookupRelease:ReleaseLookup = (channel,singleRequest) => latestPublishedRelease(channel,fetch,{singleRequest});

export type ReleaseNotice = {status:'available';version:string} |
  {status:'current'|'disabled'|'unavailable'|'checking'};

type ReleaseCheck = {channel:ReleaseChannel;tag?:string};
type LaunchReleaseCheck = (directory:string,today:string,channel:ReleaseChannel)=>void;
const claimFile = (directory:string,today:string) => join(directory,'release-check-'+today+'.json');

function saveReleaseCheck(directory:string,today:string,result:ReleaseCheck):void {
  try {
    writeFileSync(claimFile(directory,today),JSON.stringify(result));
    const yesterday = new Date(Date.parse(today)-86_400_000).toISOString().slice(0,10);
    for (const name of readdirSync(directory)) {
      const date = /^release-check-(\d{4}-\d{2}-\d{2})\.json$/.exec(name)?.[1];
      if (date && date<yesterday) rmSync(join(directory,name),{force:true});
    }
  } catch { /* An incomplete claim still prevents duplicate requests that day. */ }
}

async function finishReleaseCheck(directory:string,today:string,channel:ReleaseChannel,lookup:ReleaseLookup):Promise<ReleaseCheck> {
  let tag:string|undefined;
  try {
    const candidate = await lookup(channel,true);
    const parsed = releaseVersion(candidate);
    if (parsed?.tag === candidate && parsed.channel === channel) tag = candidate;
  } catch { /* Retry on the next UTC day. */ }
  const result = {channel,tag};
  saveReleaseCheck(directory,today,result);
  return result;
}

/** CLI commands can exit while the daily request finishes in a separate process. */
export const launchReleaseCheck:LaunchReleaseCheck = (directory,today,channel) => {
  const child = spawn(process.execPath,[fileURLToPath(import.meta.url),directory,today,channel],
    {detached:true,stdio:'ignore',windowsHide:true});
  child.once('error',()=>saveReleaseCheck(directory,today,{channel}));
  child.unref();
};

/** The installation's doctor and dashboards claim the same UTC day before making any request. */
export async function dailyReleaseNotice(root:string, installed:string|undefined, channel:ReleaseChannel, {
  enabled=true, now=new Date(), lookup=lookupRelease, wait=true, launch,
}: {enabled?:boolean;now?:Date;lookup?:ReleaseLookup;wait?:boolean;launch?:LaunchReleaseCheck} = {}):Promise<ReleaseNotice> {
  if (!enabled) return {status:'disabled'};
  if (!releaseVersion(installed??'')) return {status:'unavailable'};
  const directory = join(root,'.factory'), today = now.toISOString().slice(0,10);
  const file = claimFile(directory,today);
  const assess = (value:{channel?:unknown;tag?:unknown}):ReleaseNotice => {
    const newest = typeof value?.tag==='string' ? releaseVersion(value.tag) : undefined;
    if (value?.channel!==channel || newest?.channel!==channel || newest.tag!==value.tag) return {status:'unavailable'};
    return compareReleaseVersions(newest.version,installed!)>0 ? {status:'available',version:newest.version} : {status:'current'};
  };
  try { writeFileSync(file,'',{flag:'wx',mode:0o600}); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code!=='EEXIST') return {status:'unavailable'};
    try {
      const contents = readFileSync(file,'utf8');
      return contents ? assess(JSON.parse(contents)) : {status:'checking'};
    } catch { return {status:'unavailable'}; }
  }
  if (launch) {
    try { launch(directory,today,channel); }
    catch { saveReleaseCheck(directory,today,{channel}); return {status:'unavailable'}; }
    return {status:'checking'};
  }
  const check = finishReleaseCheck(directory,today,channel,lookup).then(assess);
  return wait ? check : {status:'checking'};
}

if (import.meta.main) {
  const [directory,today,channel] = process.argv.slice(2);
  if (directory && today && /^\d{4}-\d{2}-\d{2}$/.test(today) && (channel==='stable' || channel==='canary'))
    await finishReleaseCheck(directory,today,channel,lookupRelease);
}
