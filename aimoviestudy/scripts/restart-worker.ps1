# Restart the background worker (render + diagnosis queue).
# Usage: pwsh -File scripts\restart-worker.ps1

$ErrorActionPreference = "Stop"
$RuntimeRoot = if ($env:DOUBAORJ_ROOT) { $env:DOUBAORJ_ROOT } else { "D:\WORK\doubaorj" }
$env:Path = "$RuntimeRoot\node;" + $env:Path
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $RuntimeRoot "logs"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }

Get-Process node -ErrorAction SilentlyContinue | ForEach-Object {
  $cl = (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)").CommandLine
  if ($cl -and $cl -like "*worker*src/index.ts*") {
    Write-Host "停止旧 worker pid=$($_.Id)"
    Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
  }
}
Start-Sleep -Seconds 1

. "$root\scripts\env.ps1"
$log = Join-Path $logDir "worker.log"
$p = Start-Process -FilePath "$RuntimeRoot\node\pnpm.cmd" `
  -ArgumentList "--filter", "@repo/worker", "start" `
  -WorkingDirectory $root -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput $log -RedirectStandardError "$log.err"
Start-Sleep -Seconds 3
Write-Host "worker started pid=$($p.Id)  log=$log"
Get-Content $log -Tail 5 -ErrorAction SilentlyContinue
