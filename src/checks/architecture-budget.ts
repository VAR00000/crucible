import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArchitectureSettings} from './architecture.ts';

/** The default word budget of ARCHITECTURE.md, the one-page entry map (#562). */
export const DEFAULT_ARCHITECTURE_WORDS=500;

/** The text without its HTML comments, found by scanning for `<!--` and `-->`; an unclosed one stays as text. */
function withoutComments(text:string):string{
  let result='',at=0;
  for(;;){
    const open=text.indexOf('<!--',at);
    if(open<0)return result+text.slice(at);
    result+=text.slice(at,open);
    const close=text.indexOf('-->',open+4);
    if(close<0)return result+text.slice(open);
    at=close+3;
  }
}

/** Prose words of a Markdown page: fenced code (such as a Mermaid diagram), HTML comments and link targets do not count. */
export function architectureWords(markdown:string):number{
  const prose=withoutComments(markdown.replaceAll('\r\n','\n')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\n]*$|(?![\s\S]))/gm,''))
    .replace(/\]\([^)]*\)/g,']');
  return prose.match(/[\p{L}\p{N}]+(?:['’.\-_/][\p{L}\p{N}]+)*/gu)?.length??0;
}

/** The project's `architecture.words` from crucible.json (or the legacy herdr-factory.json), when it sets one. */
function configuredWords(directory:string):number|undefined{
  for(const name of ['crucible.json','herdr-factory.json']){
    const file=join(directory,name);
    if(!existsSync(file))continue;
    const value=JSON.parse(readFileSync(file,'utf8')) as {architecture?:unknown};
    return value.architecture===undefined?undefined:parseArchitectureSettings(value.architecture).words;
  }
}

/**
 * `crucible architecture check [directory] [--words N]`: a fast check for the project's own `checks`. It fails when
 * ARCHITECTURE.md is missing or over its word budget, and reads nothing but the repository.
 */
export function architectureCheck(directory:string|undefined,words:string|undefined):number{
  try{
    const root=resolve(directory??'.');
    if(words!==undefined&&!/^[1-9]\d{0,5}$/.test(words))throw Error('--words needs a positive whole number');
    const budget=words!==undefined?Number(words):configuredWords(root)??DEFAULT_ARCHITECTURE_WORDS;
    const file=join(root,'ARCHITECTURE.md');
    if(!existsSync(file))throw Error(`No ARCHITECTURE.md in ${root}.`);
    const count=architectureWords(readFileSync(file,'utf8'));
    if(count>budget){
      writeFileSync(2,`ARCHITECTURE.md has ${count} words, over its ${budget}-word budget by ${count-budget}. Keep it the one-page entry map; move detail into decision records and ticket documents.\n`);
      return 1;
    }
    writeFileSync(1,`ARCHITECTURE.md has ${count} of ${budget} words.\n`);
    return 0;
  }catch(error){
    writeFileSync(2,(error instanceof Error?error.message:String(error))+'\n');
    return 1;
  }
}
