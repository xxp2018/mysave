# 互评 + 积分的端到端验证：评别人的片得分 → 水评/重复评价不计分 → 3 分换推荐位 → 首页出现推荐位
# 前置：web 在 3000 端口、worker 在跑、数据库已启动
# 用法：.\scripts\e2e-social.ps1

$ErrorActionPreference = "Stop"
$base = "http://127.0.0.1:3000"
$ff = "D:\WORK\doubaorj\ffmpeg\bin\ffmpeg.exe"
$tmp = "D:\WORK\doubaorj\storage\_e2e"
$psql = "D:\WORK\doubaorj\pgsql\bin\psql.exe"
$env:PGPASSWORD = "postgres"
$env:PGCLIENTENCODING = "UTF8"
$db = @("-h", "127.0.0.1", "-U", "postgres", "-d", "daoyan_dev", "-t", "-A")

New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$clip = "$tmp\social_clip.mp4"
if (-not (Test-Path $clip)) {
  & $ff -y -hide_banner -loglevel error -f lavfi -i "testsrc2=size=720x1280:rate=30" -f lavfi -i "sine=frequency=440" `
    -t 2 -c:v libx264 -preset veryfast -c:a aac -shortest $clip 2>$null
}

function New-User([string]$nick) {
  $s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
  $email = "s$(Get-Random -Maximum 999999)@test.local"
  $r = Invoke-RestMethod -Uri "$base/api/auth/register" -Method Post `
    -Body (@{ email = $email; password = "pass12345"; nickname = $nick } | ConvertTo-Json) `
    -ContentType "application/json" -WebSession $s
  return @{ session = $s; email = $email; id = $r.user.id }
}

function New-Video($user, [string]$title) {
  $a = Invoke-RestMethod -Uri "$base/api/uploads?filename=social.mp4" -Method Post -InFile $clip -ContentType "video/mp4" -WebSession $user.session
  $body = @{ title = $title; description = "互评冒烟"; clips = @(@{ assetId = $a.asset.id; inSec = $null; outSec = $null }) } | ConvertTo-Json -Depth 6
  $res = Invoke-RestMethod -Uri "$base/api/videos" -Method Post -Body $body -ContentType "application/json" -WebSession $user.session
  $vid = $res.videoId
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Seconds 2
    $st = (& $psql @db -c "select status from videos where id='$vid';").Trim()
    if ($st -eq "published") { return $vid }
    if ($st -eq "draft") { throw "渲染失败：$vid" }
  }
  throw "等出片超时：$vid"
}

function Post-Comment($user, [string]$videoId, [string]$content) {
  return Invoke-RestMethod -Uri "$base/api/videos/$videoId/comments" -Method Post `
    -Body (@{ content = $content } | ConvertTo-Json) -ContentType "application/json" -WebSession $user.session
}

Write-Host "== 1. 用户 A 发 3 条成片 =="
$a = New-User "互评甲"
$vids = @()
1..3 | ForEach-Object { $vids += New-Video $a "互评测试片 $_"; Write-Host "   A 的第 $_ 条：$($vids[-1])" }

Write-Host "== 2. 用户 B 认真评三条（≥10 字）=="
$b = New-User "互评乙"
$expect = @(
  "第二个镜头的轴线有点跳，剪辑点上人物视线方向不连续，建议补一个过渡特写。",
  "开头 0-2 秒缺少信息递进，节奏偏平，可以考虑把动作高潮提前一拍。",
  "声音用得挺克制，环境音把空间感交代清楚了，但人声电平略高，压一点更好。"
)
$pts = 0
for ($i = 0; $i -lt 3; $i++) {
  $r = Post-Comment $b $vids[$i] $expect[$i]
  $pts = $r.points
  Write-Host "   评 $($vids[$i]) → +$($r.pointsAwarded) 分，累计 $($r.points)"
  if ($r.pointsAwarded -ne 1) { throw "应得 1 分却没得：$($r.pointsReason)" }
}
if ($pts -ne 3) { throw "三次认真评论应累计 3 分，实际 $pts" }

Write-Host "== 3. 水评 / 重复评价不计分 =="
$r1 = Post-Comment $b $vids[0] "好看"
Write-Host "   水评：+$($r1.pointsAwarded) 分（原因：$($r1.pointsReason)）"
if ($r1.pointsAwarded -ne 0) { throw "水评不应计分" }
$r2 = Post-Comment $b $vids[0] "再补一条更长的意见：这条片子的封面截帧选在第 1 秒，人物几乎还是背影，点击率可能偏低。"
Write-Host "   同片二次长评：+$($r2.pointsAwarded) 分（原因：$($r2.pointsReason)）"
if ($r2.pointsAwarded -ne 0) { throw "同一片不应重复计分" }
$r3 = Post-Comment $a $vids[0] "自己给自己写一条长一点的总结，按规则这里不该加积分。"
Write-Host "   评自己：+$($r3.pointsAwarded) 分（原因：$($r3.pointsReason)）"
if ($r3.pointsAwarded -ne 0) { throw "评自己的片不应计分" }

Write-Host "== 4. 越权与积分不足的拦截 =="
try {
  Invoke-RestMethod -Uri "$base/api/boost" -Method Post -Body (@{ videoId = $vids[0] } | ConvertTo-Json) -ContentType "application/json" -WebSession $b.session | Out-Null
  throw "B 不该能推荐 A 的片"
} catch { Write-Host "   推荐别人的片被拒：$($_.ErrorDetails.Message)" }
try {
  Invoke-RestMethod -Uri "$base/api/boost" -Method Post -Body (@{ videoId = $vids[0] } | ConvertTo-Json) -ContentType "application/json" -WebSession $a.session | Out-Null
  throw "A 只有 0 分，不该兑换成功"
} catch { Write-Host "   0 分兑换被拒：$($_.ErrorDetails.Message)" }

Write-Host "== 5. B 发自己的片，用 3 分兑换推荐位 =="
$bv = New-Video $b "乙的作品 · 待推荐"
$br = Invoke-RestMethod -Uri "$base/api/boost" -Method Post -Body (@{ videoId = $bv } | ConvertTo-Json) -ContentType "application/json" -WebSession $b.session
Write-Host "   兑换成功：剩余 $($br.points) 分，推荐到 $($br.boostUntil)"
if ($br.points -ne 0) { throw "兑换后应剩 0 分，实际 $($br.points)" }
try {
  Invoke-RestMethod -Uri "$base/api/boost" -Method Post -Body (@{ videoId = $bv } | ConvertTo-Json) -ContentType "application/json" -WebSession $b.session | Out-Null
  throw "有效期内不应重复兑换"
} catch { Write-Host "   有效期内重复兑换被拒：$($_.ErrorDetails.Message)" }

Write-Host "== 6. 首页推荐位与详情页评论渲染 =="
$homeHtml = (Invoke-WebRequest -Uri "$base/" -UseBasicParsing).Content
if ($homeHtml -notmatch "互评推荐") { throw "首页没有「互评推荐」区块" }
if ($homeHtml -notmatch [regex]::Escape($bv)) { throw "首页推荐位里没有 B 的作品" }
Write-Host "   首页已出现「互评推荐」且包含 $bv"
$watch = (Invoke-WebRequest -Uri "$base/watch/$($vids[0])" -UseBasicParsing).Content
if ($watch -notmatch "互评区") { throw "详情页没有评论区块" }
Write-Host "   详情页评论区块正常（$($vids[0])）"

Write-Host "== 7. 删除评论回退计数 =="
$before = (& $psql @db -c "select comment_count from videos where id='$($vids[0])';").Trim()
$cid = (& $psql @db -c "select id from comments where video_id='$($vids[0])' and user_id='$($b.id)' order by created_at limit 1;").Trim()
Invoke-RestMethod -Uri "$base/api/comments/$cid" -Method Delete -WebSession $b.session | Out-Null
$after = (& $psql @db -c "select comment_count from videos where id='$($vids[0])';").Trim()
Write-Host "   评论数 $before → $after"
if ([int]$after -ne ([int]$before - 1)) { throw "删除评论后计数没回退" }

Write-Host ""
Write-Host "全部通过。打开 http://localhost:3000 看推荐位，http://localhost:3000/watch/$($vids[0]) 看互评区。"

