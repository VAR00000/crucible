import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {TestContext} from 'node:test';

/** Reproduce PowerShell 7 module discovery without requiring PowerShell 7 on the test host. */
export function useForeignPowerShellModules(t:TestContext,root:string):string{
  const modules=join(root,'foreign-modules'),security=join(modules,'Microsoft.PowerShell.Security');
  mkdirSync(security,{recursive:true});
  writeFileSync(join(security,'Microsoft.PowerShell.Security.psm1'),"throw 'Fixture module cannot load in Windows PowerShell'");
  writeFileSync(join(security,'Microsoft.PowerShell.Security.psd1'),
    "@{ RootModule = 'Microsoft.PowerShell.Security.psm1'; ModuleVersion = '99.0.0'; FunctionsToExport = @('Get-Acl'); CmdletsToExport = @(); AliasesToExport = @() }");
  const previous=process.env.PSModulePath;
  const foreign=modules+';'+join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','Modules');
  t.after(()=>{
    if(previous===undefined)delete process.env.PSModulePath;
    else process.env.PSModulePath=previous;
  });
  process.env.PSModulePath=foreign;
  return foreign;
}
