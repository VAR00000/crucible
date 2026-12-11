import {execFileSync} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {linuxProcessIdentity} from './linux-process-identity.ts';
import {readProcessIdentity} from './windows-job.ts';

/** Read actual process creation time; a reused PID is a different owner. */
export function processIdentity(pid: number, remainingMs?:()=>number): string | undefined {
  if(process.platform==='linux')return linuxProcessIdentity(pid);
  try {return readProcessIdentity(pid,remainingMs);}
  catch(error) {
    if(process.platform!=='win32'||!Number.isSafeInteger(pid)||pid<=0||pid>0x7fffffff)throw error;
    // Use the same Windows creation time and UTC tick format as the native helper and older activators.
    const powershell=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    if(!isAbsolute(powershell))throw error;
    const timeout=remainingMs?.()??5000;
    if(timeout<=0)throw error;
    const script=`$ErrorActionPreference = 'Stop'
try { $target = [Diagnostics.Process]::GetProcessById(${pid}) }
catch {
  if ($_.Exception.InnerException -is [ArgumentException]) { [Console]::WriteLine('absent'); exit 0 }
  throw
}
try { [Console]::WriteLine($target.StartTime.ToUniversalTime().Ticks.ToString([Globalization.CultureInfo]::InvariantCulture)) }
finally { $target.Dispose() }
`;
    const identity=execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',script],
      {encoding:'utf8',stdio:'pipe',windowsHide:true,timeout}).trim();
    if(identity==='absent')return;
    if(!/^\d+$/.test(identity))throw error;
    return identity;
  }
}
