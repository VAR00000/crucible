import type {Invocation} from '../agents/herdr.ts';

export const missingProjectCheckStep='Project checks are missing a step';

export const addProjectCheckStep=(step:string)=>`Add ${step} as a project check after Install and before the check that needs it.`;

export function projectCheckStepHold(step:string){
  return {kind:'decision' as const,cause:{kind:'project-check-missing' as const,step},ownerOnly:true as const,
    reason:`${missingProjectCheckStep}. ${addProjectCheckStep(step)}`};
}

export function npmCheckCommand({executable,args}:Pick<Invocation,'executable'|'args'>){
  const name=executable.split(/[\\/]/).at(-1)?.toLowerCase();
  const npmArgs=/^npm(?:\.cmd|\.exe)?$/.test(name??'')?args:
    /^node(?:\.exe)?$/.test(name??'')&&args[0]?.split(/[\\/]/).at(-1)==='npm-cli.js'?args.slice(1):undefined;
  if(!npmArgs)return;
  const [verb,target]=npmArgs;
  const options=npmArgs.slice(0,npmArgs.includes('--')?npmArgs.indexOf('--'):undefined);
  const ignoreScripts=options.some(arg=>/^--ignore-scripts(?:=true)?$/.test(arg));
  if(options.some(arg=>arg.startsWith('-')&&!/^--(?:ignore-scripts(?:=true|=false)?|if-present|offline|no-audit|no-fund|silent)$/.test(arg)))return;
  if(verb==='ci'||verb==='install'&&options.slice(1).every(arg=>arg.startsWith('-')))return {install:true,ignoreScripts};
  const script=/^(?:test|t|tst)$/.test(verb??'')?'test':/^(?:run|run-script|rum|urn)$/.test(verb??'')?target:undefined;
  if(script)return {script,ignoreScripts};
}

interface NpmBuildStep {
  script:string;
  coveredBy:string[];
  installRuns:boolean;
}

export interface BuildStepEvidence {
  scripts:NpmBuildStep[];
  missingArtifact?:string;
}

export function missingBuildStepHold(evidence:BuildStepEvidence,failed:Pick<Invocation,'executable'|'args'>,
  previous:Pick<Invocation,'executable'|'args'>[]){
  const failingScript=npmCheckCommand(failed)?.script;
  const prior=previous.map(npmCheckCommand);
  const step=evidence.scripts.find(({script,coveredBy,installRuns})=>failingScript!==script&&
    !prior.some(command=>command?.script===script||command&&!command.ignoreScripts&&
      (command.install&&installRuns||command.script&&coveredBy.includes(command.script))));
  if(step)return projectCheckStepHold('npm run '+step.script);
  if(!evidence.scripts.length&&evidence.missingArtifact)
    return projectCheckStepHold(`the build that produces ${evidence.missingArtifact}`);
}
