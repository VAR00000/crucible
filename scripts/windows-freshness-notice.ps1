param([Parameter(Mandatory=$true)][string]$RequestPath)
$ErrorActionPreference='Stop'
[Diagnostics.Process]::GetCurrentProcess().PriorityClass='BelowNormal'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type 'using System; using System.Runtime.InteropServices; public static class FactoryFreshnessNoticeWindow { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); }'
$request=Get-Content -Raw -LiteralPath $RequestPath | ConvertFrom-Json
if($request.version -ne 1 -or $request.nonce -notmatch '^[a-f0-9-]{36}$' -or !$request.title -or !$request.message -or !$request.receiptPath){throw 'Invalid freshness notice request'}
$before=[FactoryFreshnessNoticeWindow]::GetForegroundWindow().ToInt64().ToString()
$shownAt=$null
$notice=New-Object System.Windows.Forms.NotifyIcon
$notice.Icon=[System.Drawing.SystemIcons]::Information
$notice.Text='Crucible skill freshness'
$notice.add_BalloonTipShown({if($null -eq $script:shownAt){$script:shownAt=[DateTime]::UtcNow}})
$started=[DateTime]::UtcNow
try {
  $notice.Visible=$true
  $notice.ShowBalloonTip(5000,$request.title,$request.message,[System.Windows.Forms.ToolTipIcon]::Info)
  $deadline=[DateTime]::UtcNow.AddSeconds(12)
  while([DateTime]::UtcNow -lt $deadline) {
    [System.Windows.Forms.Application]::DoEvents()
    if($null -ne $script:shownAt -and ([DateTime]::UtcNow-$script:shownAt).TotalSeconds -ge 2){break}
    Start-Sleep -Milliseconds 50
  }
} finally {
  $notice.Visible=$false
  $notice.Dispose()
}
$proof=[ordered]@{version=1;nonce=$request.nonce;noticeIdentity=$request.noticeIdentity;pid=$PID;identity=[Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().Ticks.ToString();displayedEvent=($null -ne $script:shownAt);shownAt=if($null -ne $script:shownAt){$script:shownAt.ToString('o')}else{$null};elapsedMs=[int]([DateTime]::UtcNow-$started).TotalMilliseconds;foregroundBefore=$before;foregroundAfter=[FactoryFreshnessNoticeWindow]::GetForegroundWindow().ToInt64().ToString();iconDisposed=$true}
$json=$proof|ConvertTo-Json -Depth 5
$file=[IO.File]::Open($request.receiptPath,[IO.FileMode]::CreateNew)
try{$bytes=[Text.Encoding]::UTF8.GetBytes($json);$file.Write($bytes,0,$bytes.Length)}finally{$file.Dispose()}
if($null -eq $script:shownAt){exit 2}
