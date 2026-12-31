# 备份：pg_dump + 存储清单，保留最近 7 份，顺手做一个磁盘阈值检查
# 用法：pwsh -File scripts\backup.ps1 [-Keep 7] [-MinFreeGB 10]
# 产物：D:\WORK\doubaorj\backups\daoyan_dev-<yyyyMMdd-HHmmss>.dump / .sql.gz / storage-<ts>.txt
# 退出码：0 正常；1 备份失败；2 磁盘告急（备份已做，但需要人处理）

param(
  [int]$Keep = 7,
  [int]$MinFreeGB = 10
)

$ErrorActionPreference = "Stop"
$RuntimeRoot = if ($env:DOUBAORJ_ROOT) { $env:DOUBAORJ_ROOT } else { "D:\WORK\doubaorj" }
$root = Split-Path -Parent $PSScriptRoot
. "$root\scripts\env.ps1" | Out-Null

$backupDir = Join-Path $RuntimeRoot "backups"
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

$ts = Get-Date -Format "yyyyMMdd-HHmmss"
$dump = Join-Path $backupDir "daoyan_dev-$ts.dump"
$plain = Join-Path $backupDir "daoyan_dev-$ts.sql"
$manifest = Join-Path $backupDir "storage-$ts.txt"
$log = Join-Path $RuntimeRoot "logs\backup.log"

function Write-Log([string]$line) {
  $stamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  "$stamp  $line" | Tee-Object -FilePath $log -Append
}

# 告警出口：配了 ALERT_WEBHOOK 就往那儿发一条（企业微信/飞书机器人/自建都能收）
function Send-Alert([string]$text) {
  if (-not $env:ALERT_WEBHOOK) { return }
  try {
    $body = @{ msgtype = "text"; text = @{ content = "【取景备份】$text" } } | ConvertTo-Json -Depth 4
    Invoke-RestMethod -Uri $env:ALERT_WEBHOOK -Method Post -ContentType "application/json; charset=utf-8" `
      -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 10 | Out-Null
  } catch {
    Write-Log "告警发送失败：$($_.Exception.Message)"
  }
}

try {
  Write-Log "开始备份"

  # 1) 逻辑备份（custom 格式，恢复能选表）
  & "$RuntimeRoot\pgsql\bin\pg_dump.exe" -U postgres -h 127.0.0.1 -d daoyan_dev -Fc -f $dump
  if ($LASTEXITCODE -ne 0) { throw "pg_dump 失败，退出码 $LASTEXITCODE" }
  $dumpSize = [math]::Round((Get-Item $dump).Length / 1KB)

  # 2) 纯 SQL 版本：方便用记事本看，换机器只装 psql 就能恢复
  & "$RuntimeRoot\pgsql\bin\pg_dump.exe" -U postgres -h 127.0.0.1 -d daoyan_dev --no-owner --no-privileges -Fp -f $plain
  if ($LASTEXITCODE -ne 0) { Write-Log "纯 SQL 版本导出失败（custom 格式仍可恢复）" }

  # 3) 存储清单：文件路径 + 字节数 + sha1，用于校验"备份之后文件还在不在"
  $storageRoot = $env:STORAGE_ROOT
  $files = Get-ChildItem -Path $storageRoot -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notlike "*\_tmp\*" }
  $lines = foreach ($f in $files) {
    $rel = $f.FullName.Substring($storageRoot.Length).TrimStart("\")
    $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA1).Hash
    "$rel`t$($f.Length)`t$hash"
  }
  $header = "# 存储清单 $ts`t文件数 $($files.Count)`t总字节 $(($files | Measure-Object Length -Sum).Sum)"
  @($header) + $lines | Set-Content -LiteralPath $manifest -Encoding UTF8

  Write-Log "备份完成：dump $dumpSize KB / 媒体 $($files.Count) 个 / 清单 $manifest"

  # 4) 保留策略：只留最近 N 份（按时间戳前缀成组删）
  $groups = Get-ChildItem -Path $backupDir -File |
    Where-Object { $_.Name -match '^(daoyan_dev|storage)-(\d{8}-\d{6})' } |
    Group-Object { $_.Name -replace '^(daoyan_dev|storage)-(\d{8}-\d{6}).*', '$2' } |
    Sort-Object Name -Descending
  $drop = $groups | Select-Object -Skip $Keep
  foreach ($g in $drop) {
    $g.Group | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }
    Write-Log "清理旧备份 $($g.Name)（$($g.Group.Count) 个文件）"
  }

  # 5) 磁盘阈值：低于阈值就喊一声（不自动删东西，删数据这种事不能交给脚本）
  $drive = Get-PSDrive -Name ([IO.Path]::GetPathRoot($RuntimeRoot).TrimEnd('\').TrimEnd(':'))
  $freeGB = [math]::Round($drive.Free / 1GB, 1)
  if ($freeGB -lt $MinFreeGB) {
    Write-Log "磁盘告急：剩余 $freeGB GB（阈值 $MinFreeGB GB），请清理 D:\WORK\doubaorj\storage\_tmp 与旧 outputs"
    Send-Alert "磁盘告急：剩余 $freeGB GB（阈值 $MinFreeGB GB）"
    exit 2
  }
  Write-Log "磁盘剩余 $freeGB GB，正常"
  exit 0
} catch {
  Write-Log "备份失败：$($_.Exception.Message)"
  Send-Alert "备份失败：$($_.Exception.Message)"
  if (Test-Path $dump) { Remove-Item -LiteralPath $dump -Force -ErrorAction SilentlyContinue }
  exit 1
}
