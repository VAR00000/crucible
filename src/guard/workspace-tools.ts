import {lstatSync,readFileSync,statSync} from 'node:fs';
import {basename,delimiter,extname,join,resolve} from 'node:path';
import type {CheckCommand} from '../project/project.ts';
import {defaultTemporalFixtureCli,resolveTemporalFixtureOverride} from '../platform/temporal-fixture-path.ts';


function regularFile(path:string){
  try{return statSync(path,{throwIfNoEntry:false})?.isFile()===true;}catch{return false;}
}

function workspaceExecutable(cwd:string,name:string,searchPath=process.env.PATH??''){
  const dirs=/[\\/]/.test(name)?[cwd]:[cwd,...searchPath.split(delimiter).filter(Boolean)];
  const names=process.platform==='win32'&&!extname(name)?[name,name+'.exe']:[name];
  for(const dir of dirs)for(const entry of names){
    const path=resolve(cwd,dir,entry);
    if(regularFile(path))return path;
  }
}

interface ToolDeclaration {path:string;testPathPrefix:string;environment?:string;delivery?:boolean;required?:boolean}
export function selectsDeclaredTool(input:ToolDeclaration,delivery:boolean,operands:string[]){
  return !!input&&typeof input.path==='string'&&!!input.path&&typeof input.testPathPrefix==='string'&&
    !!input.testPathPrefix&&(delivery?input.delivery===true:operands.some(operand=>operand.startsWith(input.testPathPrefix)));
}
export function declaredTool(cwd:string,input:ToolDeclaration){
  const override=typeof input.environment==='string'?process.env[input.environment]:undefined;
  if(input.environment==='TEMPORAL_CLI'&&input.delivery)
    return override===undefined?defaultTemporalFixtureCli(cwd):resolveTemporalFixtureOverride(override,cwd,process.env.PATH??'');
  return override===undefined?resolve(cwd,input.path):workspaceExecutable(cwd,override);
}

export interface WorkspaceVerification {
  checks?: readonly Pick<CheckCommand,'args'>[];
}

/** Observe inputs before authoring. Candidate-specific selection happens at check admission. */
export function missingWorkspaceTools(cwd:string,project:WorkspaceVerification){
  const missing=new Set<string>();
  const inspect=(path:string|undefined,label=path)=>{if(label&&(!path||!regularFile(path)))missing.add(label);};
  const commands=project.checks?.map(check=>check.args).filter(args=>
    basename(args[0]??'')==='npm-cli.js'&&(args[1]==='test'||args[1]==='run'&&['test','test:delivery'].includes(args[2]??'')));
  if(commands?.length){
    const path=join(cwd,'package.json');
    let manifest;
    try{if(!lstatSync(path).isFile())return [...missing];manifest=JSON.parse(readFileSync(path,'utf8'));}catch{return [...missing];}
    for(const args of commands){
      const delivery=args[1]==='run'&&args[2]==='test:delivery';
      const operands=args.slice(args[1]==='run'?3:2).map(arg=>arg.replaceAll('\\','/').replace(/^\.\//,''));
      for(const input of Array.isArray(manifest?.herdrFactoryCheckInputs)?manifest.herdrFactoryCheckInputs:[]){
        if(!selectsDeclaredTool(input,delivery,operands))continue;
        inspect(declaredTool(cwd,input),input.environment&&process.env[input.environment]!==undefined?'environment variable '+input.environment:undefined);
      }
    }
  }
  return [...missing];
}
