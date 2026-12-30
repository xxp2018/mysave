# 打包「换机搬迁包」：代码 + 数据库备份 + 素材 + .env 模板 + 校验清单
# 用法：pwsh -File scripts\export-machine.ps1 [-OutDir D:\somewhere] [-NoStorage]
# 只带代码/数据（约 50MB），便携运行栈（node/pgsql/ffmpeg，约 1.6GB）另外整目录拷

param(
  [string]$OutDir = "",
  [switch]$NoStorage
)

$ErrorActionPreference = "Stop"
$RuntimeRoot = if ($env:DOUBAORJ_ROOT) { $env:DOUBAORJ_ROOT } else { "D:\WORK\doubaorj" }
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$RepoRoot    = Split-Path -Parent $ProjectRoot
$pgBin       = Join-Path $RuntimeRoot "pgsql\bin"

if (-not $OutDir) {
  $OutDir = Join-Path $RuntimeRoot ("tmp\migrate-" + (Get-Date -Format "yyyyMMdd-HHmm"))
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Write-Host "搬迁包输出目录：$OutDir" -ForegroundColor Cyan

# 1. 代码（用 git archive，自动剔除 node_modules/.next/.env）
Push-Location $RepoRoot
$dirty = & git status --porcelain
if ($dirty) {
  Write-Warning "仓库有未提交改动，git archive 只会带走「已提交」的内容：`n$dirty"
}
& git archive --format=zip --output (Join-Path $OutDir "aimoviestudy-src.zip") "HEAD:aimoviestudy"
Pop-Location
Write-Host "  [1/5] 代码已打包 aimoviestudy-src.zip" -ForegroundColor Green

# 2. 数据库（自定义格式，能用 pg_restore 完整还原）
$env:PGPASSWORD = "postgres"
& "$pgBin\pg_dump.exe" -h 127.0.0.1 -p 5432 -U postgres -Fc -d daoyan_dev -f (Join-Path $OutDir "daoyan_dev.dump")
if ($LASTEXITCODE -ne 0) { throw "pg_dump 失败，确认数据库已启动（scripts\db.ps1 status）" }
Write-Host "  [2/5] 数据库已备份 daoyan_dev.dump" -ForegroundColor Green

# 3. 素材（上传视频、封面、成片）
if (-not $NoStorage) {
  robocopy (Join-Path $RuntimeRoot "storage") (Join-Path $OutDir "storage") /E /NFL /NDL /NJH /NJS /NP | Out-Null
  Write-Host "  [3/5] 素材已复制 storage\" -ForegroundColor Green
} else {
  Write-Host "  [3/5] 跳过素材（-NoStorage）" -ForegroundColor DarkYellow
}

# 4. 环境变量模板
Copy-Item -LiteralPath (Join-Path $ProjectRoot ".env") -Destination (Join-Path $OutDir "env.template.txt") -Force
Write-Host "  [4/5] 环境变量已导出 env.template.txt" -ForegroundColor Green

# 5. 校验清单
$rows = Get-ChildItem $OutDir -Recurse -File | ForEach-Object {
  [pscustomobject]@{
    文件   = $_.FullName.Substring($OutDir.Length + 1)
    MB     = [math]::Round($_.Length / 1MB, 2)
    SHA256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
  }
}
$rows | Export-Csv -NoTypeInformation -Encoding utf8 -Path (Join-Path $OutDir "清单.csv")
$rows | Sort-Object MB -Descending | Select-Object -First 8 | Format-Table -AutoSize | Out-String | Write-Host
Write-Host "  [5/5] 清单.csv 已生成" -ForegroundColor Green

$total = [math]::Round((Get-ChildItem $OutDir -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1)
Write-Host "`n搬迁包合计：$total MB" -ForegroundColor Cyan
Write-Host "下一步：把整个 D:\WORK\doubaorj 和这个目录一起拷到新机器（见 MIGRATION-换机.md 第三节）" -ForegroundColor Cyan
