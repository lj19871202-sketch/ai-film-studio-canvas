param(
  [int]$Port = 10590,
  [switch]$Restore
)

$ErrorActionPreference = "Stop"
$Locked = [bool](Get-Process LogonUI -ErrorAction SilentlyContinue)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ToonflowWindowProbe {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
}
'@

$ListenerPid = $null
try {
  $ListenerPid = (Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop |
    Select-Object -First 1).OwningProcess
} catch {}

$Process = $null
if ($ListenerPid) {
  $Process = Get-Process -Id $ListenerPid -ErrorAction SilentlyContinue
}
if ((-not $Process) -or $Process.MainWindowHandle -eq 0) {
  $Process = Get-Process | Where-Object {
    $_.MainWindowHandle -ne 0 -and
      ($_.MainWindowTitle -match "Toonflow" -or $_.ProcessName -match "toonflow")
  } | Select-Object -First 1
}

if (-not $Process) {
  [pscustomobject]@{ checked = $true; found = $false } | ConvertTo-Json -Compress
  exit 0
}

$Handle = $Process.MainWindowHandle
$MinimizedBefore = [ToonflowWindowProbe]::IsIconic($Handle)
$VisibleBefore = [ToonflowWindowProbe]::IsWindowVisible($Handle)
$Restored = $false

if ($Restore -and $MinimizedBefore) {
  [ToonflowWindowProbe]::ShowWindowAsync($Handle, 9) | Out-Null
  Start-Sleep -Milliseconds 400
  $Restored = -not [ToonflowWindowProbe]::IsIconic($Handle)
}
if ($Restore -and (-not [ToonflowWindowProbe]::IsIconic($Handle))) {
  [ToonflowWindowProbe]::SetForegroundWindow($Handle) | Out-Null
}

[pscustomobject]@{
  checked = $true
  locked = $Locked
  found = $true
  pid = $Process.Id
  title = $Process.MainWindowTitle
  handle = $Handle
  minimizedBefore = $MinimizedBefore
  visibleBefore = $VisibleBefore
  restored = $Restored
  minimizedAfter = [ToonflowWindowProbe]::IsIconic($Handle)
  visibleAfter = [ToonflowWindowProbe]::IsWindowVisible($Handle)
} | ConvertTo-Json -Compress
