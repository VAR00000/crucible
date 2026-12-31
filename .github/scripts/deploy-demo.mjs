// Puts an uploaded artifact on GitHub Pages, and tries again under a new version when GitHub does not start it.
// actions/deploy-pages always uses the commit as the version. When GitHub's queue is slow, it cancels that deployment after ten minutes,
// and every later try of the same commit gets the cancelled one back and never starts (stable 1.7.3, 2026-12-31).
import {appendFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const failed = ['deployment_failed','deployment_content_failed','deployment_cancelled','deployment_lost'];

export async function deploy({artifact,version,request,token,wait=sleep,say=console.log,tries=4,polls=30}) {
  for (let attempt = 1; attempt<=tries; attempt++) {
    const name = `${version}-${attempt}`;
    let last = '', id = name;
    try {
      const made = await request('POST','deployments',{artifact_id:artifact,pages_build_version:name,oidc_token:await token(),environment:'github-pages'});
      id = made.id ?? name;
      say(`Try ${attempt}: deployment ${id}`);
      for (let poll = 0; poll<polls; poll++) {
        await wait(10_000);
        // One answer that fails says nothing about the deployment.
        const {status} = await request('GET','deployments/'+id).catch(error=>({status:'no answer: '+error.message}));
        if (status!==last) say('  '+(status||'no status yet'));
        last = status;
        if (status==='succeed') return made.page_url;
        if (failed.includes(status)) break;
      }
    } catch (error) {say(`Try ${attempt} could not start: ${error.message}`);}
    if (!failed.includes(last)) await request('POST',`deployments/${id}/cancel`).catch(()=>{});
    if (attempt<tries) await wait(30_000*attempt);
  }
  throw Error(`GitHub Pages did not take the demo in ${tries} tries.`);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {ARTIFACT_ID,GH_TOKEN,GITHUB_API_URL,GITHUB_REPOSITORY,GITHUB_SHA,GITHUB_RUN_ID,GITHUB_RUN_ATTEMPT,GITHUB_OUTPUT,ACTIONS_ID_TOKEN_REQUEST_URL,ACTIONS_ID_TOKEN_REQUEST_TOKEN} = process.env;
  const json = async (url,options) => {
    const answer = await fetch(url,{...options,signal:AbortSignal.timeout(30_000)}), text = await answer.text();
    if (!answer.ok) throw Error(`HTTP ${answer.status} ${text.slice(0,300)}`);
    return text ? JSON.parse(text) : {};
  };
  const url = await deploy({
    artifact:Number(ARTIFACT_ID),
    version:`${GITHUB_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`,
    request:(method,path,body)=>json(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/pages/${path}`,{method,headers:{authorization:'Bearer '+GH_TOKEN,accept:'application/vnd.github+json'},...(body?{body:JSON.stringify(body)}:{})}),
    token:async()=>(await json(ACTIONS_ID_TOKEN_REQUEST_URL,{headers:{authorization:'Bearer '+ACTIONS_ID_TOKEN_REQUEST_TOKEN}})).value,
  });
  appendFileSync(GITHUB_OUTPUT,`page_url=${url}\n`);
  console.log('The demo is on '+url);
}
