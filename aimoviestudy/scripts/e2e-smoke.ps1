# 端到端验收：注册 → 上传两段素材 → 带回填入出点投稿 → 等 worker 拼接 → 逐项断言
# 前置：web 在 3000 端口、worker 在跑、数据库已启动
# 用法：.\scripts\e2e-smoke.ps1        全部通过退出码 0；有任何一条红就退出码 1
#
# 这一版的重点不是「跑通打印」，而是「说得出差在哪」：F-5.11 的片段回填（每镜各自入出点）
# 和 11.9 的服务端拼接，都用真实 ffmpeg 素材走一遍，并把关键数字断言住 ——
# 3s 整段 + 2s 取 0.5–2.0 应该拼出 4.5s、归一化到 1080×1920、带 AAC 音轨、能 Range 播放。

$ErrorActionPreference = "Stop"
$base = "http://127.0.0.1:3000"
$ff = "D:\WORK\doubaorj\ffmpeg\bin\ffmpeg.exe"
$ffprobe = "D:\WORK\doubaorj\ffmpeg\bin\ffprobe.exe"
$tmp = "D:\WORK\doubaorj\storage\_e2e"
$psql = "D:\WORK\doubaorj\pgsql\bin\psql.exe"
$db = "daoyan_dev"
$env:PGPASSWORD = "postgres"

$fails = @()
function Check($name, $ok, $extra = "") {
  if ($ok) { Write-Host "PASS  $name  $extra" }
  else { Write-Host "FAIL  $name  $extra"; $script:fails += "$name $extra" }
}
function Sql($sql) { (& $psql -h 127.0.0.1 -U postgres -d $db -t -A -F',' -c $sql).Trim() }
function Probe($path) {
  $j = & $ffprobe -v error -print_format json -show_format -show_streams $path | Out-String
  return ($j | ConvertFrom-Json)
}

New-Item -ItemType Directory -Force -Path $tmp | Out-Null

& $ff -y -hide_banner -loglevel error -f lavfi -i "testsrc2=size=720x1280:rate=30" -t 3 `
  -c:v libx264 -preset veryfast -pix_fmt yuv420p "$tmp\clip1.mp4" 2>$null
& $ff -y -hide_banner -loglevel error -f lavfi -i "testsrc2=size=1080x1920:rate=30" `
  -f lavfi -i "sine=frequency=550" -t 2 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac -shortest "$tmp\clip2.mp4" 2>$null
$p1 = Probe "$tmp\clip1.mp4"
$p2 = Probe "$tmp\clip2.mp4"
Check "测试素材生成（竖屏两段、第二段带音轨）" ($p1.streams[0].width -eq 720 -and $p2.streams[0].width -eq 1080 -and ($p2.streams | Where-Object { $_.codec_type -eq "audio" })) `
  "clip1=$($p1.streams[0].width)x$($p1.streams[0].height) $($p1.format.duration)s / clip2=$($p2.streams[0].width)x$($p2.streams[0].height) $($p2.format.duration)s"

$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$email = "e2e$(Get-Random -Maximum 99999)@test.local"
Invoke-RestMethod -Uri "$base/api/auth/register" -Method Post `
  -Body (@{ email = $email; password = "pass12345"; nickname = "端到端测试" } | ConvertTo-Json) `
  -ContentType "application/json" -WebSession $s | Out-Null
Check "注册成功" $true $email

$a1 = Invoke-RestMethod -Uri "$base/api/uploads?filename=clip1.mp4" -Method Post -InFile "$tmp\clip1.mp4" -ContentType "video/mp4" -WebSession $s
$a2 = Invoke-RestMethod -Uri "$base/api/uploads?filename=clip2.mp4" -Method Post -InFile "$tmp\clip2.mp4" -ContentType "video/mp4" -WebSession $s
Check "两段都入库（入出点回填的前提：素材有真时长）" `
  ($a1.asset.durationSec -gt 2.5 -and $a2.asset.durationSec -gt 1.5 -and $a1.asset.width -eq 720 -and $a2.asset.width -eq 1080) `
  "a1=$($a1.asset.durationSec)s $($a1.asset.width)x$($a1.asset.height) / a2=$($a2.asset.durationSec)s $($a2.asset.width)x$($a2.asset.height)"

$expectSec = [double]$a1.asset.durationSec + (2.0 - 0.5)
$body = @{
  title       = "示例成片 · 两段拼接"
  description = "自动验收测试生成（整段 3s + 取 0.5–2.0）"
  clips       = @(
    @{ assetId = $a1.asset.id; inSec = $null; outSec = $null },
    @{ assetId = $a2.asset.id; inSec = 0.5; outSec = 2.0 }
  )
} | ConvertTo-Json -Depth 6
$res = Invoke-RestMethod -Uri "$base/api/videos" -Method Post -Body $body -ContentType "application/json" -WebSession $s
$vid = $res.videoId
Check "投稿返回的总时长 = 整段 + 裁剪段（服务端按入出点算，不是拿素材原长）" `
  ([math]::Abs([double]$res.totalDurationSec - $expectSec) -lt 0.2) "接口=$([math]::Round([double]$res.totalDurationSec,2))s 预期=$([math]::Round($expectSec,2))s"

$status = ""
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Seconds 3
  $status = (Sql "select status from videos where id='$vid'").Trim()
  if ($status -eq "published") { break }
  if ($status -eq "failed" -or $status -eq "draft") { break }
}
Check "worker 拼接完成（published）" ($status -eq "published") "status=$status"
if ($status -ne "published") {
  Write-Host ((Sql "select coalesce(error,'(无 error)') from render_jobs where video_id='$vid' order by created_at desc limit 1"))
}

$row = Sql "select output_asset_id, duration_sec, width, height from videos where id='$vid'"
$outAsset, $dur, $w, $h = $row.Split(',')
Check "成片时长 = 服务端预算值（裁剪真的生效）" `
  ([math]::Abs([double]$dur - $expectSec) -lt 0.35) "成片=$dur s 预期=$([math]::Round($expectSec,2))s"
Check "成片归一化到 1080×1920（两段源尺寸不同也不会糊在一起）" ($w -eq "1080" -and $h -eq "1920") "成片=${w}x${h}"

$clipsRows = @(& $psql -h 127.0.0.1 -U postgres -d $db -t -A -F',' -c "select order_index, coalesce(in_sec::text,''), coalesce(out_sec::text,'') from clips where video_id='$vid' order by order_index")
Check "镜头表按镜序存了 2 段" ($clipsRows.Count -eq 2) "rows=$($clipsRows -join ' | ')"
$c0 = $clipsRows[0].Split(',')
$c1 = $clipsRows[1].Split(',')
Check "第 1 镜整段使用（入出点为空）" ($c0[0] -eq "0" -and $c0[1] -eq "" -and $c0[2] -eq "") "row=$($clipsRows[0])"
# numeric 会把 2.0 打成 2，这里按数值比，不按字符串比
Check "第 2 镜存住 0.5→2.0 的裁剪" `
  ($c1[0] -eq "1" -and [math]::Abs([double]$c1[1] - 0.5) -lt 0.001 -and [math]::Abs([double]$c1[2] - 2.0) -lt 0.001) "row=$($clipsRows[1])"

# 直接探成片文件：分辨率、音轨、时长三个硬指标
$outFile = "$tmp\out-$vid.mp4"
Invoke-WebRequest -Uri "$base/api/media/$outAsset" -OutFile $outFile -UseBasicParsing
$po = Probe $outFile
$vStream = $po.streams | Where-Object { $_.codec_type -eq "video" } | Select-Object -First 1
$aStream = $po.streams | Where-Object { $_.codec_type -eq "audio" } | Select-Object -First 1
Check "成片文件本身是 1080×1920 H.264" ($vStream.width -eq 1080 -and $vStream.height -eq 1920 -and $vStream.codec_name -eq "h264") `
  "$($vStream.codec_name) $($vStream.width)x$($vStream.height)"
Check "成片带 AAC 音轨（拼接不吞声）" ($aStream -and $aStream.codec_name -eq "aac") `
  "$($aStream.codec_name) $($aStream.sample_rate)Hz"
Check "成片文件时长也对得上" ([math]::Abs([double]$po.format.duration - $expectSec) -lt 0.35) "file=$([math]::Round([double]$po.format.duration,2))s"

$r = Invoke-WebRequest -Uri "$base/api/media/$outAsset" -Headers @{ Range = "bytes=0-1023" } -UseBasicParsing
Check "Range 播放返回 206（能拖动进度条）" `
  ($r.StatusCode -eq 206 -and $r.Headers['Content-Range'] -like "bytes 0-1023/*") "status=$($r.StatusCode) range=$($r.Headers['Content-Range'])"

# 播放页要能把回填结果讲出来：2 段、第 2 段写明裁 0.5→2
# React 的 SSR 会在文本节点之间插 <!-- -->，先把注释抹掉再匹配
$page = ((Invoke-WebRequest -Uri "$base/watch/$vid" -UseBasicParsing).Content) -replace "<!--.*?-->", ""
Check "播放页「镜头构成」列出 2 段" ($page -match "镜头 2" -and $page -match "2 段") "len=$($page.Length)"
Check "播放页写明第 2 镜的裁剪区间" ($page -match "裁 0.5s → 2s") ""

Write-Host ""
if ($fails.Count) {
  Write-Host "FAILED  $($fails.Count) 项没过："
  $fails | ForEach-Object { Write-Host "  - $_" }
  exit 1
}
Write-Host "ALL PASS  片段回填 + 服务端拼接端到端验收通过"
Write-Host "打开 http://localhost:3000/watch/$vid 播放"
