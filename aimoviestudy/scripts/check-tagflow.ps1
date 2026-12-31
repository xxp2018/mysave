# 四维标签落库验证：交一条片子，确认 A/B/C/D 各一个写进 video_tags，重复维度被丢掉
$ErrorActionPreference = "Stop"
$base = "http://127.0.0.1:3000"
$file = "D:\WORK\doubaorj\tmp\quota\short.mp4"
$psql = "D:\WORK\doubaorj\pgsql\bin\psql.exe"
$env:PGPASSWORD = "postgres"

$r = Invoke-WebRequest "$base/api/auth/login" -Method Post -ContentType "application/json" -Body '{"email":"s747733@test.local","password":"pass12345"}' -UseBasicParsing
$headers = @{ Cookie = (($r.Headers['Set-Cookie'] -split ';')[0]) }

$bytes = [IO.File]::ReadAllBytes($file)
$up = (Invoke-WebRequest "$base/api/uploads?filename=tagflow.mp4" -Method Post -Headers $headers -ContentType "video/mp4" -Body $bytes -UseBasicParsing).Content | ConvertFrom-Json
if (-not $up.ok) { throw "上传失败：$($up.error)" }
$assetId = $up.asset.id
"1) 素材上传 ok：$assetId 时长 $($up.asset.durationSec)s"

# 故意多给一个 B5（同维度第二个）和一个非法值 X9，看服务端是否只留 A/B/C/D 各一个
$body = @{
  title = "标签流程验证 · 可删"
  visibility = "private"
  tagCodes = @("A4", "B4", "B5", "C1", "D2", "X9")
  clips = @(@{ assetId = $assetId; inSec = $null; outSec = $null })
} | ConvertTo-Json -Depth 5
$v = Invoke-RestMethod "$base/api/videos" -Method Post -Headers $headers -ContentType "application/json" -Body $body
if (-not $v.ok) { throw "交片失败：$($v.error)" }
"2) 交片 ok：$($v.videoId)"

$rows = & $psql -U postgres -h 127.0.0.1 -d daoyan_dev -t -A -c "select t.slug from video_tags vt join tags t on t.id=vt.tag_id where vt.video_id='$($v.videoId)' order by 1"
"3) 落库标签：" + (($rows | Where-Object { $_ }) -join ", ")
$n = ($rows | Where-Object { $_ }).Count
if ($n -ne 4) { throw "期望 4 个标签（A4/B4/C1/D2），实际 $n 个" }

# 播放页应该出现三枚 B/C/D 标签签
$w = Invoke-WebRequest "$base/watch/$($v.videoId)" -Headers $headers -UseBasicParsing
$chips = [regex]::Matches($w.Content, 'href="/style\?d=[A-D]&amp;tag=[a-z0-9]+"') | ForEach-Object { $_.Value }
"4) 播放页标签签：" + ($chips -join " , ")

# 风格馆 B4 页应该能筛到这条（private 不该出现）
$s = Invoke-WebRequest "$base/api/reels?offset=0&limit=50&tag=b4" -UseBasicParsing
"5) 公开过滤是否含私密片（应为 False）：" + ($s.Content -match $v.videoId)

# 收尾：删掉这条验证片（级联删镜头/标签），素材也删
& $psql -U postgres -h 127.0.0.1 -d daoyan_dev -q -c "delete from render_jobs where video_id='$($v.videoId)'; delete from clips where video_id='$($v.videoId)'; delete from videos where id='$($v.videoId)'; delete from video_assets where id='$assetId';" | Out-Null
"6) 收尾完成"
