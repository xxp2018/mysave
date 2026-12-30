# 端到端冒烟：注册 → 上传两段素材 → 投稿 → 等 worker 出片 → 校验播放
# 前置：web 在 3000 端口、worker 在跑、数据库已启动
# 用法：.\scripts\e2e-smoke.ps1

$ErrorActionPreference = "Stop"
$base = "http://127.0.0.1:3000"
$ff = "D:\WORK\doubaorj\ffmpeg\bin\ffmpeg.exe"
$tmp = "D:\WORK\doubaorj\storage\_e2e"
$psql = "D:\WORK\doubaorj\pgsql\bin\psql.exe"
$env:PGPASSWORD = "postgres"

New-Item -ItemType Directory -Force -Path $tmp | Out-Null

& $ff -y -hide_banner -loglevel error -f lavfi -i "testsrc2=size=720x1280:rate=30" -t 3 `
  -c:v libx264 -preset veryfast "$tmp\clip1.mp4" 2>$null
& $ff -y -hide_banner -loglevel error -f lavfi -i "testsrc2=size=1080x1920:rate=30" `
  -f lavfi -i "sine=frequency=550" -t 2 -c:v libx264 -preset veryfast -c:a aac -shortest "$tmp\clip2.mp4" 2>$null
Write-Host "1/5 测试素材已生成"

$s = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$email = "e2e$(Get-Random -Maximum 99999)@test.local"
Invoke-RestMethod -Uri "$base/api/auth/register" -Method Post `
  -Body (@{ email = $email; password = "pass12345"; nickname = "端到端测试" } | ConvertTo-Json) `
  -ContentType "application/json" -WebSession $s | Out-Null
Write-Host "2/5 注册成功：$email"

$a1 = Invoke-RestMethod -Uri "$base/api/uploads?filename=clip1.mp4" -Method Post -InFile "$tmp\clip1.mp4" -ContentType "video/mp4" -WebSession $s
$a2 = Invoke-RestMethod -Uri "$base/api/uploads?filename=clip2.mp4" -Method Post -InFile "$tmp\clip2.mp4" -ContentType "video/mp4" -WebSession $s
Write-Host "3/5 上传成功：$($a1.asset.width)x$($a1.asset.height) / $($a2.asset.width)x$($a2.asset.height)"

$body = @{
  title      = "示例成片 · 两段拼接"
  description = "自动冒烟测试生成"
  clips      = @(
    @{ assetId = $a1.asset.id; inSec = $null; outSec = $null },
    @{ assetId = $a2.asset.id; inSec = 0.5; outSec = 2.0 }
  )
} | ConvertTo-Json -Depth 6
$res = Invoke-RestMethod -Uri "$base/api/videos" -Method Post -Body $body -ContentType "application/json" -WebSession $s
$vid = $res.videoId
Write-Host "4/5 投稿成功：$vid（预计 $([math]::Round($res.totalDurationSec,1)) 秒）"

for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Seconds 3
  $status = (& $psql -h 127.0.0.1 -U postgres -d daoyan_dev -t -A -c "select status from videos where id='$vid';").Trim()
  if ($status -eq "published") { break }
  if ($status -eq "draft") { throw "渲染失败，查看 render_jobs.error" }
}

$row = (& $psql -h 127.0.0.1 -U postgres -d daoyan_dev -t -A -F',' -c "select output_asset_id, duration_sec, width, height from videos where id='$vid';").Trim()
$outAsset, $dur, $w, $h = $row.Split(',')
$r = Invoke-WebRequest -Uri "$base/api/media/$outAsset" -Headers @{ Range = "bytes=0-1023" } -UseBasicParsing
Write-Host "5/5 出片：${w}x${h} $([math]::Round([double]$dur,2))s"
Write-Host "     Range 请求返回 $($r.StatusCode)，Content-Range=$($r.Headers['Content-Range'])"
Write-Host "打开 http://localhost:3000/watch/$vid 播放"
