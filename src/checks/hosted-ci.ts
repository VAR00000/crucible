import {azurePipelinesCi} from './azure-pipelines-ci.ts';
import type {CiCheck} from './ci-check.ts';
import {githubActionsCi} from './github-actions-ci.ts';
import type {CiProvider} from './remote-ci.ts';

/** Every supported CI service behind the one provider interface. */
export function hostedCi(fetcher:typeof fetch=fetch,env:NodeJS.ProcessEnv=process.env) {
  const services={'github-actions':githubActionsCi(fetcher,env),'azure-pipelines':azurePipelinesCi(fetcher,env)};
  // Azure DevOps names a repository organization/project/repository, GitHub owner/repository.
  const of=(repository:string)=>services[repository.split('/').length===3?'azure-pipelines':'github-actions'];
  return {
    repository:(url:string,service?:CiCheck['provider'])=>service?services[service].repository(url):
      Object.values(services).map(one=>one.repository(url)).find(Boolean),
    inspect:(query,run,signal)=>of(query.repository).inspect(query,run,signal),
    runActivity:(query,signal)=>of(query.repository).runActivity(query,signal),
  } satisfies CiProvider&{runActivity:ReturnType<typeof githubActionsCi>['runActivity']};
}
