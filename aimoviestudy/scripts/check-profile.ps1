# 资料页「擅长风格 + 背景图」验证：上限、非法值、上传、展示、撤下
# 上传那一步交给 check-cover.mjs（PowerShell 的 multipart 会被 Next 判成「没收到文件」）
$ErrorActionPreference = "Stop"
$base = "http://127.0.0.1:3000"

$r = Invoke-WebRequest "$base/api/auth/login" -Method Post -ContentType "application/json" -Body '{"email":"s747733@test.local","password":"pass12345"}' -UseBasicParsing
$headers = @{ Cookie = (($r.Headers['Set-Cookie'] -split ';')[0]) }

function PatchMe($obj) {
  $body = $obj | ConvertTo-Json -Depth 5
  try {
    $resp = Invoke-WebRequest "$base/api/auth/me" -Method Patch -Headers $headers -ContentType "application/json" -Body $body -UseBasicParsing
    return @{ status = $resp.StatusCode; body = ($resp.Content | ConvertFrom-Json) }
  } catch {
    $code = [int]$_.Exception.Response.StatusCode
    $text = $_.ErrorDetails.Message
    if (-not $text) { $text = $_.Exception.Response.Content.ReadAsStringAsync().Result }
    return @{ status = $code; body = ($text | ConvertFrom-Json) }
  }
}

$five = PatchMe @{ goodAt = @("A4", "B4", "C1", "D2", "D5") }
"1) 选 5 个 -> $($five.status)  $($five.body.error)"

$bad = PatchMe @{ goodAt = @("A4", "Z9") }
"2) 非法标签 -> $($bad.status)  $($bad.body.error)"

$ok4 = PatchMe @{ goodAt = @("A4", "B4", "C1", "D2", "b4") }
"3) 选 4 个（重复的 b4 去重）-> $($ok4.status)  goodAt=$($ok4.body.user.goodAt)"

# 4/5) 上传 + 回读背景图（node fetch，走浏览器的 FormData 同一条路径）
& D:\WORK\doubaorj\node\node.exe scripts\check-cover.mjs

$uid = (& "D:\WORK\doubaorj\pgsql\bin\psql.exe" -U postgres -h 127.0.0.1 -d daoyan_dev -t -A -c "select id from users where email='s747733@test.local'").Trim()
$me = Invoke-WebRequest "$base/me" -Headers $headers -UseBasicParsing
"6) /me 含擅长签（A4 韩剧 / B4 犯罪）：" + (($me.Content -match "A4 韩剧") -and ($me.Content -match "B4 犯罪"))
"7) /me 含背景图容器：" + ($me.Content -match "me-cover")

$pub = Invoke-WebRequest "$base/u/$uid" -UseBasicParsing
"8) 公开主页含擅长签：" + ($pub.Content -match "B4 犯罪") + "  含背景图：" + ($pub.Content -match "me-cover")

$del = (Invoke-WebRequest "$base/api/auth/cover" -Method Delete -Headers $headers -UseBasicParsing).Content | ConvertFrom-Json
"9) 撤掉背景图 -> ok=$($del.ok)  coverUrl=$($del.coverUrl)"
$after = Invoke-WebRequest "$base/api/cover/$uid" -UseBasicParsing -SkipHttpErrorCheck
"10) 撤掉后再读 -> $($after.StatusCode)"
