param(
  [switch]$SkipBuild
)

# Rebuild web then restart it.
# Usage: pwsh -File scripts\rebuild.ps1   /   pwsh -File scripts\rebuild.ps1 -SkipBuild

$ErrorActionPreference = "Stop"
$RuntimeRoot = if ($env:DOUBAORJ_ROOT) { $env:DOUBAORJ_ROOT } else { "D:\WORK\doubaorj" }
$env:Path = "$RuntimeRoot\node;" + $env:Path
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $RuntimeRoot "logs"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }

function Stop-Web {
  Get-Process node -ErrorAction SilentlyContinue | ForEach-Object {
    $cl = (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)").CommandLine
    if ($cl -and ($cl -like "*@repo/web*" -or $cl -like "*next*start*")) {
      Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
    }
  }
}

function Start-Web {
  . "$root\scripts\env.ps1"
  $p = Start-Process -FilePath "$RuntimeRoot\node\pnpm.cmd" `
    -ArgumentList "--filter", "@repo/web", "start" `
    -WorkingDirectory $root -PassThru -WindowStyle Hidden
  Start-Sleep -Seconds 8
  try {
    $r = (Invoke-WebRequest "http://127.0.0.1:3000/api/health" -TimeoutSec 10 -UseBasicParsing).Content
    Write-Host "web started pid=$($p.Id)  $r"
  } catch {
    Write-Host "web start failed: $($_.Exception.Message)"
  }
}

Stop-Web
Start-Sleep -Seconds 2

if (-not $SkipBuild) {
  Write-Host "building..."
  $log = Join-Path $logDir "build.log"
  Push-Location $root
  & "$RuntimeRoot\node\pnpm.cmd" --filter "@repo/web" build *> $log
  $code = $LASTEXITCODE
  Pop-Location
  Get-Content $log -Tail 10
  if ($code -ne 0) {
    Write-Host "build failed, web not restarted"
    exit 1
  }
}

Start-Web
