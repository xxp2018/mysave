# 本地 PostgreSQL 控制脚本（无需管理员、无需 Docker）
# 用法：.\scripts\db.ps1 start | stop | status | psql

param(
  [Parameter(Position = 0)]
  [ValidateSet("start", "stop", "status", "psql")]
  [string]$Action = "status"
)

$Root = if ($env:DOUBAORJ_ROOT) { $env:DOUBAORJ_ROOT } else { "D:\WORK\doubaorj" }
$PgBin = "$Root\pgsql\bin"
$Data = "$Root\pgdata"
$Log = "$Root\logs\pg.log"

switch ($Action) {
  "start" {
    & "$PgBin\pg_ctl.exe" -D $Data -l $Log -o "-p 5432" start
  }
  "stop" {
    & "$PgBin\pg_ctl.exe" -D $Data stop -m fast
  }
  "status" {
    & "$PgBin\pg_ctl.exe" -D $Data status
  }
  "psql" {
    $env:PGPASSWORD = "postgres"
    & "$PgBin\psql.exe" -h 127.0.0.1 -p 5432 -U postgres -d daoyan_dev
  }
}
