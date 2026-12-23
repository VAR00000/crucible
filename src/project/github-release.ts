import {createHash} from 'node:crypto';
import {createReadStream,createWriteStream,readFileSync} from 'node:fs';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

/** Bundled tools follow their publisher's latest release; each download is checked against that release's checksums.txt. */
export async function sha256File(path:string,timeout:number|AbortSignal=30000):Promise<string>{
 const hash=createHash('sha256'),signal=typeof timeout==='number'?AbortSignal.timeout(timeout):timeout;
 for await(const chunk of createReadStream(path,{signal,highWaterMark:1024*1024}))hash.update(chunk as Buffer);
 return hash.digest('hex');
}

export async function downloadFile(url:string,destination:string,timeoutMs=60000):Promise<void>{
 const signal=AbortSignal.timeout(timeoutMs),response=await fetch(url,{signal});
 if(!response.ok||!response.body)throw Error(`download failed (${response.status}): ${url}`);
 await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),createWriteStream(destination,{flags:'wx'}),{signal});
}

/** `<releases>/latest` redirects to `<releases>/tag/v<version>`; this needs no GitHub API quota. */
export async function latestReleaseVersion(releases:string,timeoutMs=15000):Promise<string>{
 const response=await fetch(`${releases.replace(/\/$/,'')}/latest`,{redirect:'manual',signal:AbortSignal.timeout(timeoutMs)});
 await response.body?.cancel();
 const location=response.headers.get('location')??'',version=/\/tag\/v?([^/?#]+)$/.exec(location)?.[1];
 if(response.status<300||response.status>=400||!version)throw Error(`latest release lookup failed (${response.status}) at ${releases}`);
 return decodeURIComponent(version);
}

/** Expected SHA-256 for one asset from a GNU-style checksums file (`<hex>  <name>`). */
export function checksumFor(checksums:string,asset:string):string{
 for(const line of checksums.split(/\r?\n/)){
  const match=/^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line);
  if(match&&match[2]===asset)return match[1]!.toLowerCase();
 }
 throw Error(`checksums.txt lists no SHA-256 for ${asset}`);
}

/** Download one release asset and verify it against the publisher's checksums for the same release. */
export async function downloadVerifiedAsset(releases:string,version:string,asset:string,directory:string,timeoutMs=60000):Promise<{path:string;sha256:string}>{
 const base=`${releases.replace(/\/$/,'')}/download/v${version}`,checksums=`${directory}/checksums.txt`,path=`${directory}/${asset}`;
 await downloadFile(`${base}/checksums.txt`,checksums,timeoutMs);
 const expected=checksumFor(readFileSync(checksums,'utf8'),asset);
 await downloadFile(`${base}/${asset}`,path,timeoutMs);
 const actual=await sha256File(path);
 if(actual!==expected)throw Error(`${asset} SHA-256 ${actual} differs from the published ${expected}`);
 return {path,sha256:actual};
}
