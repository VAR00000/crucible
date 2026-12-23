import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {win32,toNamespacedPath} from 'node:path';
import {createHash} from 'node:crypto';
import {CodexHookPrerequisiteError} from '../agents/codex-hooks.ts';
import {windowsPowerShellCommand} from '../platform/windows-powershell.ts';

const literal=(value:string)=>"'"+value.replaceAll("'","''")+"'";
const argument=(value:string)=>'"'+value.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';

/** Windows hooks may run under PowerShell or cmd. Paths and script text travel in the encoded command. */
export function windowsMvpCommand(executable:string,args:string[],ownedScript?:string,allowContext=false):string{
 const shell=win32.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe').replaceAll('\\','/');
 if(!/^[a-z]:\/[-a-z\d_/.]+$/i.test(shell)||process.platform==='win32'&&!existsSync(shell))
  throw new CodexHookPrerequisiteError('A shell-safe absolute Windows PowerShell system executable is required for the MVP guard');
 let script=`$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $p=$null
function Emit($stream,[string]$text){$bytes=[Text.Encoding]::UTF8.GetBytes($text);$stream.Write($bytes,0,$bytes.Length)}
function Deny([string]$reason){$denied=@{hookSpecificOutput=@{hookEventName='PreToolUse';permissionDecision='deny';permissionDecisionReason=$reason}};Emit ([Console]::OpenStandardOutput()) (ConvertTo-Json -InputObject $denied -Depth 4 -Compress)}
try {
 $p=New-Object Diagnostics.Process
 $p.StartInfo.FileName=${literal(executable)}
 $p.StartInfo.Arguments=${literal(args.map(argument).join(' '))}
 $p.StartInfo.UseShellExecute=$false; $p.StartInfo.CreateNoWindow=$true
 $p.StartInfo.RedirectStandardInput=$true; $p.StartInfo.RedirectStandardOutput=$true; $p.StartInfo.RedirectStandardError=$true
 $p.StartInfo.StandardOutputEncoding=[Text.Encoding]::UTF8; $p.StartInfo.StandardErrorEncoding=[Text.Encoding]::UTF8
 if(!$p.Start()){throw 'Factory MVP guard could not start'}
 $clock=[Diagnostics.Stopwatch]::StartNew(); function Remaining { [int][Math]::Max(1,10000-$clock.ElapsedMilliseconds) }
 $output=$p.StandardOutput.ReadToEndAsync(); $diagnostics=$p.StandardError.ReadToEndAsync()
 $inputCopy=[Console]::OpenStandardInput().CopyToAsync($p.StandardInput.BaseStream)
 if(!$inputCopy.Wait((Remaining))){throw 'Factory MVP guard input exceeded its inner command deadline'}
 $p.StandardInput.Close()
 if(!$p.WaitForExit((Remaining)) -or !$output.Wait((Remaining)) -or !$diagnostics.Wait((Remaining))){throw 'Factory MVP guard exceeded its inner command deadline'}
 $text=$output.Result; $errors=$diagnostics.Result
 if($errors){Emit ([Console]::OpenStandardError()) $errors}
 if($p.ExitCode -ne 0){throw "Factory MVP guard exited with code $($p.ExitCode)"}
 if($text.Trim()){
  $value=ConvertFrom-Json -InputObject $text -ErrorAction Stop; $decision=$value.hookSpecificOutput
  ${allowContext?`if(@($value.PSObject.Properties).Count -eq 1 -and $decision -is [pscustomobject] -and @($decision.PSObject.Properties).Count -eq 2 -and $decision.hookEventName -cin @('PreToolUse','SessionStart','SubagentStart') -and $decision.additionalContext -is [string] -and $decision.additionalContext.Length -le 4000){
   $context=@{hookSpecificOutput=@{hookEventName=$decision.hookEventName;additionalContext=$decision.additionalContext}}
   Emit ([Console]::OpenStandardOutput()) (ConvertTo-Json -InputObject $context -Depth 4 -Compress)
   return
  }`:''}
  if($value -isnot [pscustomobject] -or @($value.PSObject.Properties).Count -ne 1 -or $decision -isnot [pscustomobject] -or @($decision.PSObject.Properties).Count -ne 3 -or $decision.hookEventName -ne 'PreToolUse' -or $decision.permissionDecision -ne 'deny' -or $decision.permissionDecisionReason -isnot [string] -or [string]::IsNullOrWhiteSpace($decision.permissionDecisionReason)){throw 'Factory MVP guard returned an invalid decision'}
  Deny $decision.permissionDecisionReason
 }
}catch{
 $reason='Factory MVP guard failed: '+$_.Exception.Message
 Emit ([Console]::OpenStandardError()) ($reason+[Environment]::NewLine)
 Deny $reason
 exit 0
}
finally{if($null -ne $p){try{if(!$p.HasExited){$p.Kill();if(!$p.WaitForExit(1000)){Emit ([Console]::OpenStandardError()) 'Owned MVP guard child exit is unconfirmed'}}}catch{};$p.Dispose()}}
`;
 if(ownedScript){
  if(!win32.isAbsolute(ownedScript))throw new CodexHookPrerequisiteError('An absolute owned Windows MVP transport path is required');
  const bytes=Buffer.from(script,'utf8'),digest=createHash('sha256').update(bytes).digest('hex');
  if(existsSync(ownedScript)){
   if(!readFileSync(ownedScript).equals(bytes))throw new CodexHookPrerequisiteError('Retained Windows MVP transport changed; start a fresh invocation');
  }else writeFileSync(ownedScript,bytes,{flag:'wx'});
  // Read once, verify those exact bytes, then execute them. A path swap after
  // verification cannot change the script block, and deep paths use Win32 syntax.
  script=`$ErrorActionPreference='Stop'
try {
 $bytes=[IO.File]::ReadAllBytes(${literal(process.platform==='win32'?toNamespacedPath(ownedScript):ownedScript)})
 $hash=[Security.Cryptography.SHA256]::Create()
 try {$actual=[BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()} finally {$hash.Dispose()}
 if($actual -ne '${digest}'){throw 'Owned MVP transport bytes changed'}
 & ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($bytes)))
} catch {
 $reason='Factory MVP guard transport could not be verified'
 [Console]::Error.WriteLine($reason)
 $value=@{hookSpecificOutput=@{hookEventName='PreToolUse';permissionDecision='deny';permissionDecisionReason=$reason}}
 $output=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $value -Depth 4 -Compress))
 [Console]::OpenStandardOutput().Write($output,0,$output.Length)
 exit 0
}
`;
 }
 const command=windowsPowerShellCommand(shell,script);
 if(command.length+win32.join(process.env.SystemRoot??'C:\\Windows','System32','cmd.exe').length+14>8191)
  throw new CodexHookPrerequisiteError('The MVP guard exceeds the supported Windows cmd command-line limit; shorten the invocation path before resuming');
 return command;
}
