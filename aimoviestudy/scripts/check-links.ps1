# 个人主页外链（F-3.10）端到端验证：校验规则 + 落库 + /me 与 /u 的渲染
# 用法：pwsh -NoProfile -File .\scripts\check-links.ps1
$ErrorActionPreference = "Stop"
$BASE = "http://127.0.0.1:3000"
$EMAIL = "s747733@test.local"
$PWD_ = "pass12345"

$sess = $null
$login = Invoke-WebRequest -Uri "$BASE/api/auth/login" -Method Post `
  -Body (@{ email = $EMAIL; password = $PWD_ } | ConvertTo-Json) `
  -ContentType "application/json" -SessionVariable sess
$me = ($login.Content | ConvertFrom-Json).user
"1. 登录 $($me.nickname) ($($me.id))"

function Patch-Links($body) {
  try {
    $r = Invoke-WebRequest -Uri "$BASE/api/auth/me" -Method Patch `
      -Body ($body | ConvertTo-Json -Depth 5) -ContentType "application/json" -WebSession $sess
    return @{ code = $r.StatusCode; body = ($r.Content | ConvertFrom-Json) }
  } catch {
    $code = [int]$_.Exception.Response.StatusCode
    $text = $_.ErrorDetails.Message
    return @{ code = $code; body = if ($text) { $text | ConvertFrom-Json } else { $null } }
  }
}

$cases = @(
  @{ name = "3 条外链"; body = @{ links = @(
        @{ kind = "site"; url = "https://a.example.com" },
        @{ kind = "xhs"; url = "https://b.example.com" },
        @{ kind = "bili"; url = "https://c.example.com" }) }; want = 400 },
  @{ name = "地址不完整"; body = @{ links = @(@{ kind = "site"; url = "abc" }) }; want = 400 },
  @{ name = "javascript 协议"; body = @{ links = @(@{ kind = "site"; url = "javascript:alert(1)" }) }; want = 400 },
  @{ name = "同一种挂两条"; body = @{ links = @(
        @{ kind = "site"; url = "https://a.example.com" },
        @{ kind = "site"; url = "https://b.example.com" }) }; want = 400 },
  @{ name = "未知去处"; body = @{ links = @(@{ kind = "weibo"; url = "https://a.example.com" }) }; want = 400 },
  @{ name = "正常两条"; body = @{ links = @(
        @{ kind = "site"; url = "https://panpan.example.com/works" },
        @{ kind = "xhs"; url = "https://www.xiaohongshu.com/user/profile/abc" }) }; want = 200 }
)

$i = 2
foreach ($c in $cases) {
  $r = Patch-Links $c.body
  $ok = if ($r.code -eq $c.want) { "PASS" } else { "FAIL" }
  "$i. $($c.name) → $($r.code) [$ok] $($r.body.error)"
  $i++
}

$check = Invoke-WebRequest -Uri "$BASE/api/auth/me" -WebSession $sess
$links = ($check.Content | ConvertFrom-Json).user.links
"$i. GET /api/auth/me links = $($links | ForEach-Object { $_.kind + ':' + $_.url } | Join-String -Separator ' | ')"
$i++

$mePage = (Invoke-WebRequest -Uri "$BASE/me" -WebSession $sess).Content
"$i. /me 含「小红书」签 = $($mePage -match 'ml-chip.*小红书|小红书 ↗')；含 rel noopener = $($mePage -match 'noopener noreferrer nofollow ugc')"
$i++

$uPage = (Invoke-WebRequest -Uri "$BASE/u/$($me.id)" -WebSession $sess).Content
$uHit = [regex]::Matches($uPage, "ml-chip").Count
# 注意：React 会在两段文本之间插 <!-- -->，所以只查「个人站」三个字，不查整串
$uOk = ($uPage -match "个人站") -and ($uPage -match "noopener noreferrer nofollow ugc")
"$i. /u/$($me.id) 含「个人站」外链签 = $uOk（ml-chip ×$uHit）"
$i++

$null = Patch-Links @{ links = @() }
"$i. 清理：外链已清空"
