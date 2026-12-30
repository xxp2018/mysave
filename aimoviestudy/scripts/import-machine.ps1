# 在新机器上还原：解包代码 + 装依赖 + 建库 + 还原数据 + 拷贝素材
# 前置：已把整个 D:\WORK\doubaorj（便携运行栈）拷到同一路径，并把 export-machine.ps1 产出的搬迁包放到任意目录
# 用法：pwsh -File scripts\import-machine.ps1 -PackageDir "E:\migrate-20261230-1530"

param(
  [Parameter(Mandatory = $true)][string]$PackageDir,
  [string]$RuntimeRoot = "D:\WORK\doubaorj",
  [string]$TargetDir   = "D:\WORK\doubaosoft\aimoviestudy",
  [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"
$env:Path = "$RuntimeRoot\node;" + $env:Path
$pgBin = Join-Path $RuntimeRoot "pgsql\bin"
$logDir = Join-Path $RuntimeRoot "logs"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }

# 0. 运行栈自检
foreach ($p in @("$RuntimeRoot\node\node.exe", "$pgBin\pg_ctl.exe", "$pgBin\pg_restore.exe", "$RuntimeRoot\ffmpeg\bin\ffmpeg.exe")) {
  if (-not (Test-Path -LiteralPath $p)) {
    throw "缺少运行栈文件：$p`n请先把旧机器的整个 D:\WORK\doubaorj 目录拷到本机同路径（见 MIGRATION-换机.md 第三节）"
  }
}
Write-Host "[0/6] 运行栈检查通过" -ForegroundColor Green

# 1. 解包代码
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
Expand-Archive -LiteralPath (Join-Path $PackageDir "aimoviestudy-src.zip") -DestinationPath $TargetDir -Force
Write-Host "[1/6] 代码已解包到 $TargetDir" -ForegroundColor Green

# 2. .env（路径随 RuntimeRoot 自动改写）
$envFile = Join-Path $TargetDir ".env"
if (-not (Test-Path -LiteralPath $envFile)) {
  $tpl = Get-Content -LiteralPath (Join-Path $PackageDir "env.template.txt") -Raw
  $escaped = $RuntimeRoot.Replace('\', '\\')
  $tpl = $tpl.Replace('D:\\WORK\\doubaorj', $escaped).Replace('D:\WORK\doubaorj', $RuntimeRoot)
  Set-Content -LiteralPath $envFile -Value $tpl -Encoding utf8
  Write-Host "[2/6] .env 已生成（指向 $RuntimeRoot）" -ForegroundColor Green
} else {
  Write-Host "[2/6] .env 已存在，保留原样" -ForegroundColor DarkYellow
}

# 3. 依赖（关键：pnpm 的软链接是绝对路径，必须在新机器重装）
if (-not $SkipInstall) {
  $env:CI = "true"
  Push-Location $TargetDir
  Write-Host "[3/6] pnpm install 开始（约 1-3 分钟）..." -ForegroundColor Cyan
  & pnpm install --frozen-lockfile
  Pop-Location
  Write-Host "[3/6] 依赖安装完成" -ForegroundColor Green
} else {
  Write-Host "[3/6] 跳过依赖安装（-SkipInstall）" -ForegroundColor DarkYellow
}

# 4. 数据库：起库 → 建库 → 还原
$pgData = Join-Path $RuntimeRoot "pgdata"
$env:PGDATA = $pgData
$env:PGPORT = "5432"
$env:PGPASSWORD = "postgres"

if (-not (Test-Path -LiteralPath (Join-Path $pgData "PG_VERSION"))) {
  Write-Host "  数据目录为空，initdb 初始化..." -ForegroundColor DarkYellow
  & "$pgBin\initdb.exe" -D $pgData -U postgres -A trust -E UTF8 --locale=C | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "initdb 失败" }
}

& "$pgBin\pg_ctl.exe" -D $pgData -l (Join-Path $logDir "pg.log") -o "-p 5432" start
for ($i = 0; $i -lt 40; $i++) {
  & "$pgBin\pg_isready.exe" -h 127.0.0.1 -p 5432 > $null 2>&1
  if ($LASTEXITCODE -eq 0) { break }
  Start-Sleep -Milliseconds 500
}
if ($LASTEXITCODE -ne 0) { throw "PostgreSQL 未能在 20 秒内就绪，看 $logDir\pg.log" }

$exists = & "$pgBin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -t -A -c "select 1 from pg_database where datname='daoyan_dev'"
if (-not $exists) {
  & "$pgBin\createdb.exe" -h 127.0.0.1 -p 5432 -U postgres -E UTF8 -T template0 daoyan_dev
}

& "$pgBin\pg_restore.exe" -h 127.0.0.1 -p 5432 -U postgres -d daoyan_dev --clean --if-exists --no-owner --no-privileges (Join-Path $PackageDir "daoyan_dev.dump")
if ($LASTEXITCODE -ne 0) { throw "pg_restore 失败（退出码 $LASTEXITCODE）" }
$tables = & "$pgBin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d daoyan_dev -t -A -c "select count(*) from information_schema.tables where table_schema='public'"
Write-Host "[4/6] 数据库已还原，public 表数 = $tables（应为 22）" -ForegroundColor Green

# 5. 素材
$srcStorage = Join-Path $PackageDir "storage"
if (Test-Path -LiteralPath $srcStorage) {
  robocopy $srcStorage (Join-Path $RuntimeRoot "storage") /E /NFL /NDL /NJH /NJS /NP | Out-Null
  Write-Host "[5/6] 素材已合并到 $RuntimeRoot\storage" -ForegroundColor Green
} else {
  Write-Host "[5/6] 搬迁包内无 storage，跳过（新上传的视频会从零开始）" -ForegroundColor DarkYellow
}

# 6. 收尾
Write-Host "[6/6] 还原完成。接下来在本项目目录执行：" -ForegroundColor Cyan
Write-Host "    pwsh -File scripts\rebuild.ps1"          -ForegroundColor White
Write-Host "    pwsh -File scripts\restart-worker.ps1"   -ForegroundColor White
Write-Host "    然后打开 http://localhost:3000/api/health 应返回 ok:true" -ForegroundColor White
