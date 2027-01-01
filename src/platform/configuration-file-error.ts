import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {visit} from 'jsonc-parser';

type Location = {line:number;column:number};

export class ConfigurationFileError extends Error {
  readonly file:string;
  readonly location?:Location;

  constructor(file:string,cause:unknown,context?:string,location?:Location){
    super(context?`${context}: ${String(cause)}`:cause instanceof Error?cause.message:String(cause),{cause});
    this.file=file;
    this.location=location;
  }
}

/** A validation failure whose message is Crucible's own fixed text, never configuration content, so setup status and the dashboard may show it. */
export class ConfigurationRuleError extends Error {}

export function withConfigurationFile<T>(file:string,load:()=>T,context?:string):T{
  try{return load();}
  catch(error){throw new ConfigurationFileError(file,error,context);}
}

export function parseConfigurationJson(file:string,text:string,context?:string){
  try{return JSON.parse(text);}
  catch(error){
    // Node's syntax errors can contain an excerpt and may omit the location.
    // Keep JSON.parse as the strict parser and use structured diagnostics for the display location.
    let location:Location|undefined;
    visit(text,{onError(_code,_offset,_length,line,column){
      location??={line:line+1,column:column+1};
    }},{disallowComments:true});
    throw new ConfigurationFileError(file,error,context,location);
  }
}

/** What the owner reads when a settings file is no valid JSON; undefined for another failure. */
export function brokenSettings(error:unknown,project?:string):string|undefined{
  if(!(error instanceof ConfigurationFileError)||!error.location)return;
  const {line,column}=error.location;
  // It begins with a word that may take a capital: the name of the file may not.
  return `The file ${basename(error.file)}${project?` of project ${project}`:''} can't be read: line ${line}, column ${column}. Repair it${project?' and commit it':''}.`;
}

/** The same for a project file that another reader refused. */
export function brokenProjectFile(file:string,project:string):string|undefined{
  try{parseConfigurationJson(file,readFileSync(file,'utf8'));}
  catch(error){return brokenSettings(error,project);}
}

export function configurationFileProblem(error:unknown,fallbackFile:string):string{
  const failure=error instanceof ConfigurationFileError?error:undefined;
  const file=basename(failure?.file??fallbackFile);
  if(failure?.location){
    const {line,column}=failure.location;
    return `${file} cannot be parsed (line ${line}, column ${column})`;
  }
  const cause=failure?failure.cause:error;
  // Other messages can quote configuration values or absolute paths, so only the system's error code or the error class is shown.
  const code=(cause as NodeJS.ErrnoException|undefined)?.code;
  return `${file} cannot be loaded: ${cause instanceof ConfigurationRuleError?cause.message:/^E[A-Z]+$/.test(code??'')?code:cause instanceof Error?cause.constructor.name:'Error'}`;
}
