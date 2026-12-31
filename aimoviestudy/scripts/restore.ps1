# 恢复（演练用）：把某份备份导进另一个库，验证备份真的能用
# 用法：pwsh -File scripts\restore.ps1 [-Dump <file>] [-TargetDb daoyan_restore] [-Drop]
# 默认取 backups 里最新的一份；-Drop 表示演练完就删库

param(
  [string]$Dump,
  [string]$TargetDb = "daoyan_restore",
  [switch]$Drop
)

$ErrorActionPreference = "Stop"
$RuntimeRoot = if ($env:DOUBAORJ_ROOT) { $env:DOUBAORJ_ROOT } else { "D:\WORK\doubaorj" }
$root = Split-Path -Parent $PSScriptRoot
. "$root\scripts\env.ps1" | Out-Null

$psql = "$RuntimeRoot\pgsql\bin\psql.exe"
$pgRestore = "$RuntimeRoot\pgsql\bin\pg_restore.exe"

if (-not $Dump) {
  $Dump = Get-ChildItem (Join-Path $RuntimeRoot "backups") -Filter "daoyan_dev-*.dump" |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Dump -or -not (Test-Path -LiteralPath $Dump)) { throw "找不到备份文件，请先跑 backup.ps1" }
Write-Host "用 $Dump 恢复到 $TargetDb"

# 建空库（存在就先删，演练不碰原库 daoyan_dev）
& $psql -U postgres -h 127.0.0.1 -d postgres -v ON_ERROR_STOP=1 -c "drop database if exists $TargetDb" | Out-Null
& $psql -U postgres -h 127.0.0.1 -d postgres -v ON_ERROR_STOP=1 -c "create database $TargetDb" | Out-Null

& $pgRestore -U postgres -h 127.0.0.1 -d $TargetDb --no-owner --no-privileges $Dump
if ($LASTEXITCODE -ne 0) { throw "pg_restore 失败，退出码 $LASTEXITCODE" }

# 校验：关键表行数必须大于 0，否则视为恢复失败（空库也能"恢复成功"）
$checks = @("users", "videos", "video_assets", "comments", "events")
foreach ($t in $checks) {
  $n = & $psql -U postgres -h 127.0.0.1 -d $TargetDb -t -A -c "select count(*) from $t"
  Write-Host ("  {0,-14} {1}" -f $t, $n)
  if ([int]$n -le 0) { throw "表 $t 恢复后是空的，备份有问题" }
}

Write-Host "恢复演练通过：$TargetDb 可以正常查询" -ForegroundColor Green

if ($Drop) {
  & $psql -U postgres -h 127.0.0.1 -d postgres -c "drop database if exists $TargetDb" | Out-Null
  Write-Host "已删除演练库 $TargetDb"
}
