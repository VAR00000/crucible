import {existsSync} from 'node:fs';
import {backendIntakeCommand} from '../backend-command.ts';
import {triageBindings,type BackendSelection,type DecisionRole} from '../backend-config.ts';
import type {Invocation} from '../herdr.ts';
import type {Project} from '../project.ts';
import {invocationTimeouts} from '../timeouts.ts';

/** Prepare triage and ruling review with the read-only policy used for planning. */
export function roleTurn(team:{project:Project;backend?:BackendSelection},
  owner:Pick<Invocation,'cwd'|'directory'|'instructions'|'mvpGit'|'routineApproval'>,
  role:DecisionRole,prompt:string,request:{id:string;directory:string},bounded?:true,readSources:string[]=[]):
  {invocation?:Invocation;finding?:string}{
  const {backend}=team;
  if(!backend?.configuration)return {finding:`No configured ${role} backend`};
  const {configuration}=backend;
  const bound={...configuration,roles:{...configuration.roles,orchestrator:triageBindings(configuration)[role]}};
  const project=owner.mvpGit?.pinnedFiles?{...team.project,repo:owner.cwd}:team.project;
  let command;
  try{
    command=backendIntakeCommand(bound,backend.commands??{},backend.frozenPermissions)({id:'triage',project:team.project.id,revision:0,ready:false,pending:false,
      messages:[],notes:'',sources:[],instructions:owner.instructions},project);
  }catch(error){return {finding:error instanceof Error?error.message:String(error)};}
  const evidence=[...(owner.directory&&existsSync(owner.directory)?[owner.directory]:[]),...readSources];
  const mvpSources=command.mvpReadSources?{
    mvpReadSources:{directories:[project.repo,...evidence],files:command.mvpReadSources.files},
    mvpGit:owner.mvpGit??(owner.routineApproval?.workspace&&{
      branch:owner.routineApproval.workspace.branch,base:owner.routineApproval.workspace.base}),
  }:{};
  if(evidence.length&&command.backend?.cli!=='codex')command.args.push('--add-dir',...evidence);
  return {invocation:{...command,stdin:prompt,id:request.id,directory:request.directory,cwd:owner.cwd,
    ...mvpSources,...(bounded?{decisionRole:role}:{}),modelObservation:1,timeoutMs:invocationTimeouts(team.project).verifier||30*60_000}};
}
