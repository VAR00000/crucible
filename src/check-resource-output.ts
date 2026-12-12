export const maxDiagnosticLength=4096;
const errorPrefix=/^(?:(?:error|fatal|oserror|socketexception|ioexception)(?: [\w.-]+)?:\s*|npm (?:error|ERR!)\s+)/i;
const resourceError=/\b(?:only one usage of each socket address|(?:address|port|endpoint) (?:is )?(?:already )?in use|(?:resource )?(?:lock|mutex) (?:is )?(?:already )?(?:held|busy)|(?:database|file) is locked)\b/i;
const networkBindingError=/\b(?:could not|cannot|failed to|unable to) (?:bind|listen)(?: (?:to|on))? (?:a |the )?(?:port|socket|address|endpoint)\b/i;
const legacyBindingError=/\b(?:(?:could not|cannot|failed to|unable to) bind|bind(?:ing)? (?:failed|error))\b/i;
const addressCode=/\b(?:wsa)?eaddrinuse\b/i;
const addressDiagnostic=/^(?:(?:listen|bind) )?(?:wsa)?eaddrinuse(?:\s*:|$)/i;
const compilerDiagnostic=/^(?:error\s+TS\d+\b|(?:[a-z]:)?[^:\r\n]+(?:\(\d+,\s*\d+\)|:\d+:\d+):\s*error\b)/i;

function busyCheckLine(line:string,legacy:boolean):boolean{
  if(line.length>maxDiagnosticLength)return false;
  const message=line.trim();
  if(!legacy&&compilerDiagnostic.test(message))return false;
  const bindingError=legacy?legacyBindingError:networkBindingError;
  if(errorPrefix.test(message))return addressCode.test(message)||resourceError.test(message)||bindingError.test(message);
  return addressDiagnostic.test(message)||resourceError.exec(message)?.index===0||bindingError.exec(message)?.index===0;
}

export function busyCheckOutput(output:string):boolean{
  return output.split('\n').some(line=>busyCheckLine(line,false));
}

// Native receipts also feed workflows with the controller marker disabled.
export const legacyBusyCheckLine=(line:string)=>busyCheckLine(line,true);
export const legacyBusyCheckOutput=(output:string)=>output.split('\n').some(legacyBusyCheckLine);

export function busyCheckEndpoint(output:string):boolean{
  return output.split('\n').some(line=>!compilerDiagnostic.test(line.trim())&&
    /^\s*(?:Error:\s*)?(?:port|endpoint|address)(?:[ \t]+\S+)?[ \t]+(?:is[ \t]+)?(?:busy|(?:already[ \t]+)?in use)\b/i.test(line));
}

/** The last line an environment check (#615) prints when its environment cannot be reached: an infrastructure failure, not a finding. */
export const environmentUnavailableMarker='Crucible environment unavailable:';
export const ENVIRONMENT_UNAVAILABLE_EXIT=75;
/** Only the wrapper's own last line counts, so a check that merely prints the words is not mistaken for an unreachable environment. */
export const environmentUnavailableOutput=(output:string)=>
  output.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).at(-1)?.startsWith(environmentUnavailableMarker)===true;
