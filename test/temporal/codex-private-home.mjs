import { executeFixture } from '../fixture-process.ts';

export async function protectPrivateHome(home) {
  await executeFixture('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
    $ErrorActionPreference = 'Stop'
    $acl = [System.Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $env:HERDR_FIXTURE_PRIVATE_HOME -AclObject $acl
    $actual = Get-Acl -LiteralPath $env:HERDR_FIXTURE_PRIVATE_HOME
    if (!$actual.AreAccessRulesProtected -or $actual.Access.Count -ne 1 -or
        $actual.Access[0].IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]) -ne $identity) {
      throw 'Fixture authentication directory is not private to the invoking identity'
    }`],
  { env: { ...process.env, HERDR_FIXTURE_PRIVATE_HOME: home } });
}
