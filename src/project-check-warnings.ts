import {existsSync,readFileSync} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';

const nodeInstall=/^(?:call\s+)?(?:corepack\s+)?(?:npm|pnpm|yarn|bun)(?:\.(?:cmd|exe))?\s+(?:ci|i|install)\b/i;
const pythonInstall=/^(?:(?:(?:py|python[\d.]*)(?:\.exe)?\s+-m\s+)?pip[\d.]*(?:\.exe)?\s+install|uv(?:\.exe)?\s+(?:sync|pip\s+install)|(?:poetry|pipenv|pdm)\s+(?:install|sync)|tox|nox)\b/i;
const syncsPython=(line:string)=>pythonInstall.test(line)||/^uv(?:\.exe)?\s+run\b/i.test(line)&&!/(?:^|\s)--no-sync\b/.test(line);

/** Advisory only. Wrapper scripts can prepare their own environment. */
export function projectCheckWarnings(file:string,project:{repo?:unknown;checks?:unknown;cleanChecks?:unknown}):string[]{
  if(typeof project.repo!=='string'||project.cleanChecks===false||!Array.isArray(project.checks)||!project.checks.length)return [];
  const repo=resolve(dirname(file),project.repo);
  let scripts:Record<string,string>={},nodeDependencies=false;
  try{
    const manifest=JSON.parse(readFileSync(join(repo,'package.json'),'utf8'));
    scripts=manifest.scripts??{};
    nodeDependencies=['dependencies','devDependencies','optionalDependencies'].some(key=>Object.keys(manifest[key]??{}).length>0);
  }catch{/* This warning does not validate project manifests. */}
  const pythonProject=['pyproject.toml','requirements.txt','requirements-dev.txt','setup.py','setup.cfg','Pipfile'].some(name=>existsSync(join(repo,name)));
  if(!nodeDependencies&&!pythonProject)return [];

  const commands:string[]=[],seen=new Set<string>();
  const examine=(line:string)=>{
    for(let command of line.split(/&&|\|\||[;|\n]/)){
      command=command.trim().replace(/^(?:cmd(?:\.exe)?\s+\/[ck]|(?:bash|sh)\s+-c|(?:pwsh|powershell)(?:\.exe)?\s+-command)\s+["']?/i,'');
      commands.push(command);
      const npm=/^(?:call\s+)?npm(?:\.cmd)?\s+(?:(?:run(?:-script)?)\s+([\w:.-]+)|(test))\b/i.exec(command);
      const name=npm?.[1]??npm?.[2];
      if(!name||seen.has(name))continue;
      seen.add(name);
      for(const script of [`pre${name}`,name])if(typeof scripts[script]==='string')examine(scripts[script]);
    }
  };
  for(const entry of project.checks){
    if(typeof entry?.executable==='string'&&Array.isArray(entry.args))examine([basename(entry.executable),...entry.args].join(' '));
  }
  const missing=[nodeDependencies&&!commands.some(command=>nodeInstall.test(command))?'Node':undefined,
    pythonProject&&!commands.some(syncsPython)?'Python':undefined].filter(Boolean);
  return missing.length?[`Checks do not install dependencies automatically. No ${missing.join(' or ')} install step was found for a clean checkout. If your checks need project dependencies, declare an install step or use a check command that installs them.`]:[];
}
