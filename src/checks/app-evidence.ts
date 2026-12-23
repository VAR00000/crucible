import {fileURLToPath} from 'node:url';
import {readAffectedPaths,validRepositoryPath,pathMatches} from './affected-checks.ts';
import {ConfigurationRuleError} from '../platform/configuration-file-error.ts';
import {parseEnvironmentCommand} from './environments.ts';
import type {AppEvidence} from '../contracts/project-types.ts';
export type {AppEvidence} from '../contracts/project-types.ts';

/**
 * Running-app evidence (#897): a project command that starts the app from the candidate and saves what it shows, so the
 * Verifier judges behaviour as well as code. It runs as a check; the files and their `evidence.json` list stay beside its logs.
 */
export const appEvidenceCheckName='app evidence';
export const appEvidenceWhen=['off','matching','all'] as const;
export const DEFAULT_EVIDENCE_IMAGES=6;
const MAX_EVIDENCE_IMAGES=20;
export interface AppEvidenceSetting extends Omit<AppEvidence,'when'> {
  when:typeof appEvidenceWhen[number];executable:string;args:string[];timeoutMs?:number;environment?:string;
}
export interface AppEvidenceSpec extends AppEvidence {
  command:{executable:string;args:string[]};
  /** The command as declared, which differs from `command` when an environment wrapper runs it. */
  declared:{executable:string;args:string[]};
  environment?:string;
}

export const appEvidenceCli=fileURLToPath(new URL(import.meta.url.endsWith('.ts')
  ?'../app-evidence-cli.ts':'../app-evidence-cli.js',import.meta.url));

const settingKeys=['executable','args','when','paths','maxImages','timeoutMs','environment'];

/** The top-level `appEvidence` object. Without it the feature is off; `{"when":"off"}` alone records that the owner declined it. */
export function parseAppEvidenceSetting(value:unknown):AppEvidenceSetting|undefined{
  const setting=value as Record<string,unknown>;
  const invalid=(problem:string)=>new ConfigurationRuleError(`appEvidence ${problem}`);
  if(!setting||typeof setting!=='object'||Array.isArray(setting)||Object.keys(setting).some(key=>!settingKeys.includes(key)))
    throw invalid(`accepts only ${settingKeys.join(', ')}`);
  if(setting.when==='off'&&Object.keys(setting).length===1)return;
  const command=parseEnvironmentCommand({executable:setting.executable,args:setting.args},'appEvidence');
  const when=setting.when===undefined?'matching':setting.when as AppEvidenceSetting['when'];
  if(!appEvidenceWhen.includes(when))throw invalid('when must be off, matching or all');
  const paths=setting.paths;
  if(paths!==undefined&&(!Array.isArray(paths)||!paths.length||!paths.every(validRepositoryPath)))
    throw invalid('paths must list repository-relative files, or directories ending in /');
  if(when==='matching'&&paths===undefined)throw invalid('needs paths (what users see) unless when is "all" or "off"');
  const maxImages=setting.maxImages===undefined?DEFAULT_EVIDENCE_IMAGES:setting.maxImages as number;
  if(!Number.isSafeInteger(maxImages)||maxImages<1||maxImages>MAX_EVIDENCE_IMAGES)
    throw invalid(`maxImages must be a whole number from 1 to ${MAX_EVIDENCE_IMAGES}`);
  const timeoutMs=setting.timeoutMs,environment=setting.environment;
  if(timeoutMs!==undefined&&(!Number.isSafeInteger(timeoutMs)||(timeoutMs as number)<1))throw invalid('timeoutMs must be a positive integer');
  if(environment!==undefined&&typeof environment!=='string')throw invalid('environment must name an environment profile');
  return {executable:command.executable,args:command.args,when,...(paths?{paths:paths as string[]}:{}),maxImages,
    ...(timeoutMs===undefined?{}:{timeoutMs:timeoutMs as number}),...(environment===undefined?{}:{environment})};
}

/**
 * Why this candidate needs no capture, or undefined to capture. An unchanged candidate (setup verification, a target that
 * already satisfies the ticket) is captured: there is nothing to match and the behaviour is what is in question.
 */
export function skippedCapture(spec:Pick<AppEvidence,'when'|'paths'>,cwd:string,base?:string,candidate?:string):string|undefined{
  if(spec.when==='all'||!base||!candidate||base===candidate)return;
  const changed=readAffectedPaths(cwd,base,candidate);
  if(changed.some(path=>spec.paths?.some(pattern=>pathMatches(path,pattern))))return;
  return `No changed file is under appEvidence paths (${spec.paths?.join(', ')}).`;
}
