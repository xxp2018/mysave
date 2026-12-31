# 本地免 Docker 开发栈（Windows，全部装在 D:\WORK\doubaorj）
# 用法：. .\scripts\env.ps1   然后 node / pnpm / ffmpeg 都可用

$RuntimeRoot = if ($env:DOUBAORJ_ROOT) { $env:DOUBAORJ_ROOT } else { "D:\WORK\doubaorj" }

# Node 22 + 全局 pnpm
$env:Path = "$RuntimeRoot\node;" + $env:Path
# FFmpeg
$env:Path = "$RuntimeRoot\ffmpeg\bin;" + $env:Path
# PostgreSQL 客户端/服务端
$env:Path = "$RuntimeRoot\pgsql\bin;" + $env:Path

$env:PGDATA = "$RuntimeRoot\pgdata"
$env:PGPORT = "5432"
$env:FFMPEG_BIN = "$RuntimeRoot\ffmpeg\bin\ffmpeg.exe"
$env:FFPROBE_BIN = "$RuntimeRoot\ffmpeg\bin\ffprobe.exe"
$env:STORAGE_ROOT = "$RuntimeRoot\storage"
$env:DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5432/daoyan_dev?schema=public"
# 本地开发库固定口令，脚本里 pg_dump/psql 不带 -W 也不会卡在输密码
if (-not $env:PGPASSWORD) { $env:PGPASSWORD = "postgres" }
$env:PGCLIENTENCODING = "UTF8"

# 本机私有配置（对象存储凭证等）单独放 env.local.ps1，不入库；没有就还是纯本地存储
$localEnv = Join-Path $PSScriptRoot "env.local.ps1"
if (Test-Path -LiteralPath $localEnv) { . $localEnv }

Write-Host "已加载本地栈环境：node $(node -v) / pnpm $(pnpm -v) / pg 16.6 / ffmpeg 9.1" -ForegroundColor Green
