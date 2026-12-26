# Puts the tests' working files on the runner's local D: drive, and names the folder in CRUCIBLE_CI_TEMP for later steps.
# C: is a slow remote disk there: npm ci takes 125 to 176 s in the profile's Temp and 9 s on D:, and 3000 SQLite commits 12.5 s and 0.5 s.
$folder = Join-Path $env:LOCALAPPDATA 'Temp'
if ((Test-Path -LiteralPath 'D:\') -and (Get-PSDrive D).Free -gt 20GB) {
  # Crucible refuses state below a folder that another account owns or can write to, and a runner's D:\ belongs to a service account.
  # The checkout first gets its own copy of today's rights, and D:\ itself stays readable: one test runs setup from it as a new standard user.
  $steps = @('D:\a', '/inheritance:d'),
    @('D:\', '/setowner', '*S-1-5-32-544'),
    @('D:\', '/inheritance:r', '/grant:r', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F'),
    @('D:\', '/remove', '*S-1-5-32-545', '*S-1-1-0', '*S-1-5-11', '*S-1-3-0'),
    @('D:\', '/grant', '*S-1-5-32-545:RX')
  foreach ($step in $steps) {
    icacls @step /q
    if ($LASTEXITCODE -ne 0) { throw 'Could not make D:\ private to the administrators' }
  }
  $folder = 'D:\t'
  New-Item -ItemType Directory -Path $folder -Force | Out-Null
}
"CRUCIBLE_CI_TEMP=$folder" >> $env:GITHUB_ENV
Write-Host "Working files go to $folder"
