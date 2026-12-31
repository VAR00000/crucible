// Puts an uploaded artifact on GitHub Pages and makes sure that the site really shows it.
// GitHub knows a deployment by its version, which has to be a commit of the repository. actions/deploy-pages always uses the commit of the
// run. When GitHub's queue is slow, it cancels that deployment after ten minutes, and every later try of the same commit gets the cancelled
// one back and never starts (stable 1.7.3, 2026-12-31). So a later try here goes under another commit, an older one. It is only a name: what
// is shown is the artifact. If that commit was deployed before, GitHub may report its old success, so the site itself has the last word.
import {appendFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const failed = ['deployment_failed','deployment_content_failed','deployment_cancelled','deployment_lost'];
const poll = 10_000, queueMs = 600_000, silentMs = 60_000, liveMs = 180_000;

/** `versions`: commits to use as the version, one per try. `live`: whether the site shows this run's files. */
export async function deploy({artifact,versions,request,token,live,wait=sleep,say=console.log}) {
  for (const [index,version] of versions.entries()) {
    let id = version, last;
    try {
      const made = await request('POST','deployments',{artifact_id:artifact,pages_build_version:version,oidc_token:await token()});
      id = made.id ?? version;
      say(`Try ${index+1}: deployment ${id}`);
      for (let waited = 0; waited<queueMs; waited += poll) {
        await wait(poll);
        // One answer that fails says nothing about the deployment.
        const {status} = await request('GET','deployments/'+id).catch(error=>({status:'no answer: '+error.message}));
        if (status!==last) say('  '+(status||'no status'));
        last = status;
        // No status at all is a version that GitHub does not start again.
        if (status==='succeed' || failed.includes(status) || !status && waited>=silentMs) break;
      }
      if (last==='succeed') for (let waited = 0; waited<liveMs; waited += poll) {
        if (await live(made.page_url)) return made.page_url;
        await wait(poll);
      }
    } catch (error) {say(`Try ${index+1} could not start: ${error.message}`);}
    if (last==='succeed') say('  The site does not show it.');
    else if (!failed.includes(last)) await request('POST',`deployments/${id}/cancel`).catch(()=>{});
  }
  throw Error(`GitHub Pages did not take the demo in ${versions.length} tries.`);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {ARTIFACT_ID,STAMP,GH_TOKEN,GITHUB_API_URL,GITHUB_REPOSITORY,GITHUB_SHA,GITHUB_RUN_ID,GITHUB_OUTPUT,ACTIONS_ID_TOKEN_REQUEST_URL,ACTIONS_ID_TOKEN_REQUEST_TOKEN} = process.env;
  const json = async (url,bearer,method='GET',body) => {
    const answer = await fetch(url,{method,signal:AbortSignal.timeout(30_000),headers:{authorization:'Bearer '+bearer,accept:'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const text = await answer.text();
    if (!answer.ok) throw Error(`HTTP ${answer.status} ${text.slice(0,300)}`);
    return text ? JSON.parse(text) : {};
  };
  const api = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/`;
  // Another run starts at another place, so that it does not meet the same names again.
  const older = (await json(`${api}commits?sha=${GITHUB_SHA}&per_page=90`,GH_TOKEN)).slice(1).map(({sha})=>sha);
  const from = Number(GITHUB_RUN_ID)%(older.length||1);
  const url = await deploy({
    artifact:Number(ARTIFACT_ID),
    versions:[GITHUB_SHA,...[...older.slice(from),...older.slice(0,from)].slice(0,3)],
    request:(method,path,body)=>json(api+'pages/'+path,GH_TOKEN,method,body),
    token:async()=>{
      const {value} = await json(ACTIONS_ID_TOKEN_REQUEST_URL,ACTIONS_ID_TOKEN_REQUEST_TOKEN);
      console.log('::add-mask::'+value);
      return value;
    },
    live:page=>fetch(`${page}deployed.txt?run=${STAMP}-${Date.now()}`,{signal:AbortSignal.timeout(30_000)}).then(async answer=>answer.ok&&(await answer.text()).trim()===STAMP).catch(()=>false),
  });
  appendFileSync(GITHUB_OUTPUT,`page_url=${url}\n`);
  console.log('The demo is on '+url);
}
