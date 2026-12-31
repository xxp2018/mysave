# 上传风控行为验证：单条时长 / 单日条数 / 单月额度
$ErrorActionPreference = "Stop"
$base = "http://127.0.0.1:3000"
$tmp = "D:\WORK\doubaorj\tmp\quota"

$login = Invoke-RestMethod "$base/api/auth/login" -Method Post -ContentType "application/json" -Body '{"email":"s747733@test.local","password":"pass12345"}'
$r = Invoke-WebRequest "$base/api/auth/login" -Method Post -ContentType "application/json" -Body '{"email":"s747733@test.local","password":"pass12345"}' -UseBasicParsing
$cookie = ($r.Headers['Set-Cookie'] -split ';')[0]
$headers = @{ Cookie = $cookie }

function Up($file, $mime) {
  $bytes = [IO.File]::ReadAllBytes($file)
  try {
    $resp = Invoke-WebRequest "$base/api/uploads?filename=$([IO.Path]::GetFileName($file))" -Method Post -Headers $headers -ContentType $mime -Body $bytes -UseBasicParsing
    return @{ status = $resp.StatusCode; body = ($resp.Content | ConvertFrom-Json) }
  } catch {
    $code = [int]$_.Exception.Response.StatusCode
    # PS7 的异常体是 HttpResponseMessage，取正文要走 ErrorDetails 或 Content
    $text = $_.ErrorDetails.Message
    if (-not $text) { $text = $_.Exception.Response.Content.ReadAsStringAsync().Result }
    return @{ status = $code; body = ($text | ConvertFrom-Json) }
  }
}

$q0 = (Invoke-RestMethod "$base/api/uploads" -Headers $headers).quota
"初始额度：今天 $($q0.todayCount)/$($q0.perDay) 条 · 本月 $($q0.monthSec)/$($q0.perMonthSec) 秒"

$ok1 = Up "$tmp\short.mp4" "video/mp4"
"1) 3 秒短片 -> $($ok1.status)  ok=$($ok1.body.ok)  今天已传=$($ok1.body.quota.todayCount)"

$long = Up "$tmp\long.mp4" "video/mp4"
"2) 70 秒长片 -> $($long.status)  $($long.body.error)"

# 把今天的条数垫到 5 条（插 3 条假素材，稍后删掉）
$psql = "D:\WORK\doubaorj\pgsql\bin\psql.exe"
$env:PGPASSWORD = "postgres"
$uid = (& $psql -U postgres -h 127.0.0.1 -d daoyan_dev -t -A -c "select id from users where email='s747733@test.local'").Trim()
$sql = @"
insert into video_assets (owner_id, kind, status, storage_key, mime, size_bytes, duration_sec, width, height, has_audio)
select '$uid', 'upload', 'ready', 'uploads/quota-test/' || g || '.mp4', 'video/mp4', 1024, 2, 320, 240, false
from generate_series(1,3) g;
"@
$f = "$tmp\fill.sql"
[IO.File]::WriteAllText($f, $sql, [Text.UTF8Encoding]::new($false))
& $psql -U postgres -h 127.0.0.1 -d daoyan_dev -q -f $f | Out-Null

$full = Up "$tmp\short.mp4" "video/mp4"
"3) 条数打满后再传 -> $($full.status)  $($full.body.error)"

# 月度额度：把假素材的时长改成 600 秒，模拟这个月已经用满
& $psql -U postgres -h 127.0.0.1 -d daoyan_dev -q -c "update video_assets set duration_sec=600 where storage_key like 'uploads/quota-test/%'" | Out-Null
& $psql -U postgres -h 127.0.0.1 -d daoyan_dev -q -c "delete from video_assets where owner_id='$uid' and created_at >= now()::date and id not in (select id from video_assets where storage_key like 'uploads/quota-test/%')" | Out-Null
$month = Up "$tmp\short.mp4" "video/mp4"
"4) 月度额度用满 -> $($month.status)  $($month.body.error)"

# 收尾：删掉假素材
& $psql -U postgres -h 127.0.0.1 -d daoyan_dev -q -c "delete from video_assets where storage_key like 'uploads/quota-test/%'" | Out-Null
$after = (Invoke-RestMethod "$base/api/uploads" -Headers $headers).quota
"收尾后额度：今天 $($after.todayCount) 条 · 本月 $($after.monthSec) 秒"
