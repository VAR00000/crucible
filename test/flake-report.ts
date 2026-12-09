import {writeFileSync} from 'node:fs';

export interface Flake {
 file:string;
 failures:{test:string;error:string}[];
 firstError:string;
 firstDurationMs:number;
 retryDurationMs:number;
}

export function describeFlake(file:string,output:string,status:string,firstMs:number,retryMs:number):Flake{
 const failures:Flake['failures']=[];
 const firstLine=(value:string)=>value.trim().slice(0,500);
 for(const match of output.matchAll(/^([ \t]*)not ok \d+ - (.+)\r?\n([\s\S]*?)^\1[ \t]+\.\.\.[ \t]*\r?$/gm)){
  const [, ,test,diagnostic]=match;
  if(/failureType: 'subtestsFailed'/.test(diagnostic!))continue;
  const detail=/^[ \t]+error: (?:\|[-+]?\r?\n[ \t]+)?([^\r\n]*)/m.exec(diagnostic!)?.[1]??'';
  const error=firstLine(detail.replace(/^'(.*)'$/,'$1').replaceAll("''","'")||
   /^[ \t]+code: '([^']+)'/m.exec(diagnostic!)?.[1]||status);
  failures.push({test:firstLine(test!),error});
 }
 for(const match of output.matchAll(/^(?:FAIL|ERROR): (.+)\r?\n-{5,}\r?\n([\s\S]*?)(?=^[-=]{5,}|(?![\s\S]))/gm)){
  const error=match[2]!.trim().split(/\r?\n/).at(-1);
  failures.push({test:firstLine(match[1]!),error:firstLine(error||status)});
 }
 const firstError=failures[0]?.error??(status==='TIMEOUT'?'Test file timed out':
  firstLine(output.split(/\r?\n/).find(line=>line.trim()&&!line.startsWith('TAP version'))||'Test file failed without output'));
 return {file,failures,firstError,firstDurationMs:Math.round(firstMs),retryDurationMs:Math.round(retryMs)};
}

export function writeFlakeReport(flakes:Flake[],destination?:string):void{
 if(destination)writeFileSync(destination,JSON.stringify({flakes},null,2)+'\n');
 const summary=process.env.GITHUB_STEP_SUMMARY;
 if(process.env.GITHUB_ACTIONS==='true'&&summary){
  const heading='\n### Flaky test files\n\n';
  const lines=flakes.map(({file,failures,firstError,firstDurationMs,retryDurationMs})=>
   `    ${file} — ${failures.map(({test})=>test).join(', ')||'file failure'} — ${firstError} (${firstDurationMs} ms → ${retryDurationMs} ms)\n`);
  writeFileSync(summary,heading+(lines.join('')||'No files passed on retry.\n'),{flag:'a'});
 }
}
