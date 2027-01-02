# 本地开发环境与进度 · 导演学习与AI短片社区

> 这台机器上 **Docker Desktop 装不了**（原因见第五节），所以用「便携二进制 + Postgres 表队列」把开发栈跑通。
> 安装物都在 `D:\WORK\doubaorj`，项目代码在 `D:\WORK\doubaosoft\aimoviestudy`（git 仓库在上级目录 `D:\WORK\doubaosoft`，分支 `aimoviestudy`）。

## 一、已经装好的东西

| 组件 | 版本 | 位置 | 用途 |
| --- | --- | --- | --- |
| Node.js | v22.14.0 | `D:\WORK\doubaorj\node` | 运行时 |
| pnpm | 9.15.9 | 同上（全局） | monorepo 包管理 |
| FFmpeg / ffprobe | 9.1 essentials | `D:\WORK\doubaorj\ffmpeg\bin` | 转码、拼接、抽帧 |
| PostgreSQL | 16.6 便携版 | `D:\WORK\doubaorj\pgsql`，数据目录 `D:\WORK\doubaorj\pgdata` | 主库 + 渲染队列 |
| 素材/成片/封面 | — | `D:\WORK\doubaorj\storage` | 本地对象存储替身 |

数据库：`postgresql://postgres:postgres@127.0.0.1:5432/daoyan_dev`，**22 张表**（含 sessions / render_jobs）。

## 二、每天开工

```powershell
cd D:\WORK\doubaosoft\aimoviestudy
.\scripts\db.ps1 start        # 起数据库
. .\scripts\env.ps1           # 加载 node/pnpm/ffmpeg 到 PATH

pnpm dev                      # 开发模式，http://localhost:3000
pnpm dev:worker               # 另开窗口，负责拼接/转码
```

已构建好的生产模式（当前正在跑的就是这个）：

```powershell
pnpm --filter @repo/web build
pnpm --filter @repo/web start
pnpm --filter @repo/worker start
```

## 三、现在能做什么（M1 第一条竖切，已端到端验证）

| 页面/接口 | 说明 |
| --- | --- |
| `/` | 首页：今日命题（含兜底题）+ 最新成片信息流（封面 + 时长） |
| `/login` | 邮箱注册 / 登录，30 天会话 cookie（库内存 sha256 摘要，scrypt 密码） |
| `/upload` | 多段素材串行上传（带进度）→ 排序 → 设入点/出点 → 填标题提交 |
| `/watch/[id]` | 成片播放（支持 Range 拖动），制作中自动 2.5 秒轮询，失败显示原因 |
| `POST /api/uploads` | 裸二进制流式落盘，单段 ≤300MB，ffprobe 校验时长/分辨率/音轨 |
| `POST /api/videos` | 建 video + clips + 渲染任务；校验素材归属、单镜时长、总时长 ≤600s |
| `GET /api/media/[assetId]` | 素材/成片/封面读取，支持 `Range`，未发布成片仅作者可见 |

渲染链路（`apps/worker`）：`render_jobs` 表 + `FOR UPDATE SKIP LOCKED` 抢任务 → 每段归一化成
1080×1920 / 30fps / yuv420p / 48kHz 立体声（无音轨自动补静音）→ `concat -c copy` → 抽第 1 秒做封面 →
写回 `video_assets(output/cover)` 并把 video 置为 `published`。失败原因写进 `render_jobs.error`，
最多重试 3 次，超时（>15 分钟）任务自动回收。

### 三·五、互评与积分（M1 第二刀，已端到端验证）

动机：社区最怕"没人评"。所以把「认真评别人」直接变成可消费的东西——积分换推荐位。

规则（先跑起来，后面再调参数）：

| 规则 | 数值 | 说明 |
| --- | --- | --- |
| 计分门槛 | 每条 ≥10 字 | 少于 10 字算水评，不扣分也不给分 |
| 计分范围 | 只能评别人的片 | 评自己的作品不计分（防自刷） |
| 同一片 | 只计一次 | 同一作者同一成片刷多条长评不加分 |
| 每日上限 | 24 小时最多 5 分 | 防脚本刷分 |
| 兑换 | 3 分 = 24 小时推荐位 | 只能推荐自己已发布的作品，有效期内不可重复兑换 |

页面与接口：

| 位置 | 说明 |
| --- | --- |
| `/watch/[id]` 互评区 | 评论列表（昵称/时间/可删自己的）+ 输入框，发表后即时提示"是否计分、当前几分" |
| `/watch/[id]` 推荐位卡片 | 作者本人可见：显示积分余额，积分够就一键上推荐位，有效期内倒计时 |
| `/` 互评推荐 | 只在有生效推荐位时出现，按 `boost_until` 倒序 |
| 顶部导航 | 显示当前积分 |
| `POST /api/videos/[id]/comments` | 发表评论（2–500 字），事务内加评论数 + 计分判定，返回 `pointsAwarded / pointsReason / points` |
| `GET /api/videos/[id]/comments` | 该片全部已过审评论（M1 无机审，先直接置 `pass`） |
| `DELETE /api/comments/[id]` | 删自己的（管理员/版主可删任意），评论数同步回退 |
| `POST /api/boost` | 兑换推荐位；扣分用带条件的 `UPDATE ... WHERE points >= 3`，并发下不会扣成负数 |

数据模型改动：`videos` 表新增 `boost_until timestamptz`（迁移 `0002_heavy_mandroid.sql`）。
`comments` / `likes` / `follows` 表本来就在 22 张表里，这次把 `comments` 用起来了，`likes`/`follows` 仍空着。

### 三·六、页面原型改造（「取景」风格）

按用户提供的 HTML 原型《原型（会员只卖皮肤+诊断）》重做 UI 层，接口与业务逻辑零改动。

怎么做的：

1. 原型存 `design/prototype-raw.html`；把它的 `<style>` 抽成 `apps/web/app/proto.css`（去掉原型自己的视图路由块）。
2. `app/globals.css` = `@import "tailwindcss"` + `@import "./proto.css"` + 一层兼容别名（`--space-*`/`--radius-*`/`--border`/`--text-*`、`.shell/.row/.stack/.input/.page/.player/.slide-media video` 等）。
3. `app/layout.tsx`：服务端取当前用户 + 热门专题（`leftJoin videos` + `groupBy` + 按片数倒序取 5），渲染 `<AppShell>`；原型字体（Noto Serif SC / Noto Sans SC / JetBrains Mono）走 `<link>`。**不再注入皮肤样式**——原型自带调色板，皮肤切换留到会员期。
4. `components/app-shell.tsx`：桌面三栏 = 左 rail（首页/专题/刷片/风格馆/创作台/消息/我的 + 开拍 CTA + 页脚声明）+ 中间 `.main` + 右 rightbar（我的进度环 / 热门专题 / 今日一镜 / 新人必看）；移动端底部 `.tabbar`（中间圆形开拍）；未开放入口点按出 toast「XX · 下一期开放」。
5. `components/reels-feed.tsx`：竖向 snap 滚动 + `IntersectionObserver` 滚到哪播哪，默认静音可一键开声。

页面清单（`next build` 18 条路由）：

| 路由 | 内容 |
| --- | --- |
| `/` | hero（本地 `public/hero.jpg`）+ 常驻命题卡（同题墙 3 格封面）+ 刚交的 + 学习路径 6 节点 + 风格馆 8 格 + 刷片精选 + 今日一镜 + 新手急救 + 「会员只多两样」条 |
| `/topic` | 原型专题页：crumb + topic-hero + chips + statrow + 交片卡 + 同题墙（推荐位优先）+ 结构反馈示例 + 会员条 |
| `/reels` | 刷片页：`?start=<videoId>` 支持深链；首屏 hook-slide 说明「看什么」，之后整屏竖向刷片 |
| `/watch/[id]` | crumb + statrow + 播放器 + 镜头构成 + 推荐位卡（作者可见）+ 互评区 |
| `/upload` | 换成 `div.page` + crumb + 「开拍 · 交一条」，**上传/裁剪/排序逻辑一字未改** |
| `/login` | 原型风格表单（field/label + sheet-actions） |

踩到的两个真问题：

- 原型 hero 用的 `media.doubao.com` 外链图在页面里加载不出来（整块黑）→ 生成一张「深夜剧场走廊 + 暖光人影」存 `apps/web/public/hero.jpg`（1400 宽 / 44KB）。
- `ORDER BY boost_until DESC` 在 Postgres 里 NULL 排最前，导致没上推荐位的片反而优先 → 改成 `boost_until desc nulls last`（`/topic`、`/reels` 都改）。

注：截图里右栏「我的进度」外面那圈白框不是样式缺陷，是浏览器自动化工具注入的 `data-inspector-id` 高亮（实测 `border:0`，白框来自注入的 `box-shadow: 0 0 0 1px`）。

### 三·七、L1 知识卡 + 术语词典（M1 第三刀）

PRD 要求「先做 L1 全部」——因为 L1 直接决定用户能不能交第一份作业。这一刀把学习路径从占位变成能读能查的真页面。

内容在哪：`apps/web/content/learn.ts`（纯静态 TS，改文案不用动数据库）

- `L1_CARDS`：5 张卡（L1-1 镜头运动七种 / L1-2 运动的意义判断 / L1-3 主观与客观视角 / L1-4 视线匹配与 180 度轴线 / L1-5 单镜头叙事入门）。每张卡 = 一句话结论 + 4～7 个要点（每个要点带具体做法或参数）+ 常见错误 3 条 + 自检 2 条 + 10 分钟小练习 + 关联术语。
- `TERMS`：20 条术语，按 PRD 清单一条不少 —— 景别、特写、全景、焦段、景深、光圈、构图、三分法、机位、仰拍、俯拍、运镜、推拉摇移、轴线、越轴、正反打、匹配剪辑、蒙太奇、J Cut、L Cut。每条 = 3 行解释 + 一句「看片时看哪里」+ 关联知识卡。
- `LEVELS`：6 关目录（L1 ready，其余 `ready:false` 显示「待上线」）。

页面：

| 路由 | 内容 |
| --- | --- |
| `/learn` | L1 目录：5 张卡网格（每卡配 16:9 主视觉）+ 出口作业 A1 + 后面 5 关 + 术语入口 |
| `/learn/[slug]` | 卡片详情：L1-1～L1-5 静态预渲染（`generateStaticParams`），要点/常见错误/自检/练习/术语 chips/上一张下一张 |
| `/glossary` | 术语词典：按 5 组分类 + 客户端搜索（中文名、英文名、解释都能搜）+ 每条挂对应知识卡链接 |

入口改造：首页学习路径 L1 节点变可点（显示 `1/5`）；首页「学习路径」右上角改为「L1 五张卡已上线」；新手急救「术语词典」、右栏「新人必看」两条、左栏新增「学习」导航，全部指向这两处。

配图：5 张 16:9 主视觉由 AI 生成后压到 8～42KB，存 `apps/web/public/learn/l1-1.jpg … l1-5.jpg`。

验证：`pnpm --filter @repo/web build` 21 条路由全过（`/learn/[slug]` 5 条 prerendered）；`/learn`、`/learn/l1-4`、`/glossary`、`/`、`/topic`、`/reels` 全部 200；术语搜索「越轴」只筛出 1 条，正常。

维护方式：加卡 = 往 `L1_CARDS` 追加一条（`slug` 自动生成路由）；加词 = 往 `TERMS` 追加一条（`cards` 填对应卡号即可反链）。后续要做「读完打卡 / 进度记录」时，把这套静态内容迁进 DB，`users` 那一侧加学习进度表即可，页面结构不用改。

### 三·八、看片诊断浅版（M1 第四刀，规则版，不接模型）

出片即诊断：worker 渲染完成 → 发布成片 → 自动跑一遍结构分析 → 把指标写 `video_metrics`、把反馈写 `diagnoses`（`depth='shallow'`）。全程用 FFmpeg 确定性计算，一次 0 token、几秒钟跑完。

指标怎么来的（`apps/worker/src/jobs/analyze.ts`）：

| 指标 | 取法 |
| --- | --- |
| 镜头数 / 每镜时长 | FFmpeg 场景切分 `select='gt(scene,0.32)',showinfo`，从 stderr 里取 `pts_time` |
| 检测不可信时回落 | 切点数为 0、平均镜长 < 0.35s、或 > 30 镜 → 直接用用户自己的片段入点出点（同色素材、纯彩条会走到这条） |
| 平均亮度（每镜） | 每镜中点抽一帧，`crop` 掉底部 15%（竖屏硬字幕会抬亮度）+ `signalstats` 读 `YAVG` |
| 黑场 | `blackdetect=d=0.2:pix_th=0.10` |
| 静音时长 | `silencedetect=n=-38dB:d=1`；无音轨直接记全片静音 |

规则判定 11 条（S1 首镜过长 / S2 镜长太平均 / S3 忽快忽慢无过渡 / S4 单镜超长 / S5 短到看不清 / S6 相邻亮度断开 / S7 全静音或大半静音 / S8 中间黑场 / S9 结尾收不住 / S10 一镜撑整片 / S11 切得太碎），命中后按严重度排序取前 3 条当问题、前 2 条当改法，再按主问题给 1 部参考片（《爆裂鼓手》/《老男孩》/《寄生虫》/《荒野猎人》/《燃烧》/《爱乐之城》）。**不做越轴判定**（PRD 11.8.6：误报率高会打死有用率）。

如果真只测出 0～1 条硬问题，就如实显示「这次只测到 N 条」，不硬凑 3 条；改法仍然给满 2 条可执行动作。

页面：`/watch/[id]` 播放器下方新增「结构反馈」卡 —— 一段结构判定 + 节奏曲线（每根柱 = 一个镜头时长，柱色亮度 = 该镜平均亮度）+ 3 问题（每条带具体镜号/秒数证据）+ 2 改法 + 1 参考片 + 与命题的结构契合度（镜头数/时长/结尾/有声音，4 项打勾）。卡底明确写「规则版，只判结构」。

接口：`GET /api/videos/[id]` 多返回一个 `diagnosis` 字段（status / summary / score）。补跑历史成片不需要重渲染：

```powershell
pnpm --filter @repo/worker exec tsx src/dev/analyze-backfill.ts          # 全部已发布
pnpm --filter @repo/worker exec tsx src/dev/analyze-backfill.ts <videoId> # 单条
pnpm --filter @repo/worker exec tsx src/dev/smoke-diagnose.ts            # 造一条 4 段片验证规则
```

`smoke-diagnose` 实测：造「4s 暗场 + 1s 亮场 + 3s 中灰 + 1s 黑场、无音轨」→ 切出 4 镜（4 / 1 / 3 / 1s）、检出 3 处亮度跳变与 1 段黑场、命中 S1/S6/S7/S8、输出 3 问题 2 改法 1 参考片，`SMOKE PASS`。

### 三·九、视觉打磨层（配色与质感）

原型 CSS 不动，新增 `apps/web/app/polish.css`，在 `globals.css` 里按 `tailwind → proto → polish` 的顺序加载，**只覆盖 token 和关键组件**，改坏了删这一行就回到原型。

改了什么：

- **底色与分层**：`--bg #08080A`、`--s1 #111116`、`--s2 #17171D`、`--s3 #1F1F27`，卡片从"和背景一个色"变成能看出层次的三个台阶；正文 `--ink2 #B0ABA3` 抬亮，说明文字不再糊在背景里。
- **主色**：`--accent #FF5A2C`（更热）+ 新增 `--accent-2 #FFB03A` 琥珀副色；标题强调字用 `#FF9A5E → #FF5A2C → #FFB03A` 渐变裁字（`background-clip:text`），比纯色更有温度。
- **质感**：卡片统一 `linear-gradient(180deg, rgba(255,255,255,.035), transparent) + 顶部 1px 内高光 + 大半径低透明度投影`；全页一层 3.5% 细噪点（`body::after` + SVG feTurbulence）去掉大面积纯色的塑料感；顶部一束 7% 暖光（`body::before`）。
- **层级**：区块标题前加 3px 渐变竖条；左栏选中项加渐变底 + 左侧发光竖条；右栏 `h3` 前加 4px 主色圆点；topbar 底部一条横向渐变发丝光。
- **交互**：主按钮改渐变 + 内高光 + 暖色外发光，hover 抬 1px；卡片 hover 抬 3px + 主色描边；输入框 focus 主色描边 + 3px 光晕；chip hover 变主色；统一 `:focus-visible` 描边与细滚动条。
- **看片页**：竖屏播放器从"撑满整列 1180px 高"收到 `max-width 430px` 居中，下面才看得到结构反馈卡。

验证：`next build` 21 条路由全过；`/`、`/topic`、`/learn`、`/learn/l1-4`、`/glossary`、`/watch/[id]`、`/login`、`/upload`、`/reels` 全部 200 且无样式错位。截图见 `design/v2-home.png`、`v2-topic.png`、`v2-learn.png`、`v2-diagnosis.png`。

改完只想重启不重建：`pwsh -File scripts\rebuild.ps1 -SkipBuild`。

### 三·十、刷片页的"手机画幅" + 窄屏修复

**刷片页 `/reels` 在桌面端原来是一片顶到天花板的纯黑**：430px 的内容列贴在左边，右半边空着，看起来像样式没加载。现在做成一个真正的竖向手机屏：

- 整屏给一层很暗的暖光氛围（`radial-gradient` + 左右两处 4~7% 的橙、琥珀光），不再有"死黑"；
- `.reels-view.on` 在 ≥1024px 改成 flex 居中，`.reels-feed` 收成 `430 × 764`（正好 9:16）的圆角画幅，加 1px 描边和深投影，视觉上就是"在刷手机"；
- 手机端保持全屏满幅，不加框。

**窄屏（手机）实际测出两个真问题，都已修**：

1. **横向溢出 54px**：顶栏 flex 里搜索框是 `flex:1` 但默认 `min-width:auto`，被输入框的固有宽度顶住，把「登录 / 注册」整颗按钮推到屏幕外，页面能左右滑。修法：≤1023px 给 `.searchbox` 和内部 `input` 加 `min-width:0`、按钮 `flex:none; white-space:nowrap`。
2. **手机首屏太"高"**：hero 顶部 88px 留白是给桌面写的，390 宽时标题被压到屏幕下半屏。修法：≤600px 改成 `padding:62px 16px 26px`，同时把只对桌面有意义的「演示」图标按钮收掉，给搜索框腾出位置。

验证：390×844 实测 `clientWidth 380 / scrollWidth 384`（只剩 topbar 自身 -20px 边距的 4px，不产生横滑）；四页截图见 `design/m-home.png`、`m-reels.png`、`m-watch.png`、`m-learn.png`、`m-glossary.png`。

### 三·十一、手机尺寸截图脚本（为什么需要它）

`msedge --headless --screenshot --window-size=390,844` **不可靠**：它按更宽的布局视口渲染再裁成 390，截出来文字被切、按钮被切，会让人以为页面有 bug（实测过一次假阳性）。要真机宽度就用 CDP 的视口覆盖：

```powershell
D:\WORK\doubaorj\node\node.exe scripts\shot-mobile.mjs "http://127.0.0.1:3000/" design\m-home.png 390 844
```

脚本自带两个能力：宽度 < 600 时自动开 `mobile:true` + DPR 2（截图 780×1688，字是清晰的）；≥ 600 时按 1 倍截桌面（`1280 1000` 出桌面图）。它自己拉起一个独立的 Edge（profile 在 `D:\WORK\doubaorj\tmp\cdp-profile`），截完就退出，不占你的浏览器。

### 三·十二、逐镜清单 + 命题约束落地（诊断第二步的第一半）

PRD 11.8.5 第二步要"景别/机位/越轴 → `per_shot[]`"。**不做景别/机位**（要人脸框或主体检测，本机没有 CV 依赖，硬猜就是误报），先做免费也能算准的那一半——**逐镜账本**：

- 每个镜头一行：起止时间、时长、平均亮度（`signalstats` 的 `YAVG`）、明暗差（`YHIGH − YLOW`）、画面变化量（全片扫一次 `metadata=print` 拿每帧 `scene_score`，按镜头窗口取均值）。
- 打标规则在 `shotFlags()` 里：`dark` 亮度 < 42、`blown` > 205、`flat` 明暗差 < 45 **且** 亮度在 55–200 之间（纯黑/纯白画面不算"发灰"，避免误报）、`static` 变化量 < 0.015 且时长 ≥ 2s、`busy` > 0.15。
- 新增三条规则：**S12** 全片一半以上镜头偏暗/过曝（带全片均值）、**S13** 六成镜头发灰没有明暗层次、**S14** 有镜头几乎不动还拖到 3s 以上。参考片新增 `still` 家族 →《俄罗斯方舟》。
- 前端 `DiagnosisCard` 在契合度上面插入「逐镜清单」（`polish.css` 第 19 段）：有标记的镜整行描橙、右侧挂中文标签，卡底把标记翻成一句可执行动作。

同时把**命题约束真正写进了 DB**：`topics.rules` 原来全是 `null`，`buildChecks` 只能走默认 1–8 镜 / 3–60 秒。现在兜底命题写入 `{"minShots":1,"maxShots":3,"minDurationSec":3,"maxDurationSec":15}`，诊断结果多一个 `topicScope{title,bound}`，卡上显示"契合度 4/4 · 用一个镜头讲清一次犹豫"；没挂命题的片子则显示"通用口径"并说明投稿时选命题就会换过来。

```sql
-- 写命题约束（本机 psql 必须走 UTF8 文件，直接 -c 传中文引号会被切）
update topics set rules = '{"minShots":1,"maxShots":3,"minDurationSec":3,"maxDurationSec":15}'::jsonb where is_fallback = true;
-- 历史成片原来 topic_id 全是 null，挂到兜底命题后契合度才生效
update videos set topic_id = (select id from topics where is_fallback limit 1) where topic_id is null and status = 'published';
```

实测：`0823e0e3`（2 镜 4.52s）现在逐镜给到 `亮 126 / 差 169 / 变 0.000`，第 1 镜标「不动」并触发 S14；契合度从"要求 1–8 镜 / 3–60 秒"变成"要求 1–3 镜 / 3–15 秒"且 4/4 通过。冒烟片（4s 暗 + 1s 亮 + 3s 中灰 + 1s 黑）命中 S1/S14/S6 → 3 条问题 2 条改法，`SMOKE PASS`；把 `flat` 加上亮度区间后，原来误报的 S13「4/4 镜发灰」消失。

截图：`design/v3-diagnosis-shots.png`（桌面逐镜清单）、`design/m-watch-shots.png`（390 宽手机版）。

### 三·十三、异步诊断接口 + 额度钩子（诊断走向后台、走向会员）

原来诊断是"渲染完顺带跑一次"的副作用，用户不敢重跑，也没法排队。这一刀把它变成**正规异步任务**（PRD 11.8.3 的接口形状）：

- **队列不引 Redis**：直接拿 `diagnoses` 表当队列。`queue.ts` 新增 `claimDiagnosisJob()`（`update ... from picked ... for update skip locked`，只捞 `status='queued'`，抢中即置 `running`）、`finishDiagnosisJob()`、`failDiagnosisJob()`。
- **接口**：`POST /api/diagnosis {videoId, level?}` → 202 `{jobId, status:'queued', reused}`；`GET /api/diagnosis/:jobId` → `{status, result?, error?, quota?}`。basic 有幂等：同一条片已有 queued/running 任务就把那个 jobId 还回来（`reused:true`）。
- **worker 出片优先、诊断兜底**：先 `claimJob()` 跑渲染，没有待渲染才 `claimDiagnosisJob()`。诊断任务里兜底镜头边界**优先复用上一版 `video_metrics.shotLengths`**（同色素材切点检不出来时比"平均切"准）。
- **额度钩子（不写支付）**：`level:'deep'` 时统计当月 deep 次数，`>=30` 返回 **402**「本月 30 次深度诊断已用完，下月 1 日恢复」+ `quota{used,limit}` + `exits[]`；未满也返回 402「深度诊断还在开发，先用免费基础版」。深度分析本身**没实现**（`users.tier` 已可判会员）。basic 免费不限额。
- **指标历史**：`video_metrics` 不再删旧行，每次插一条、只留最近 10 条——后面做"这版比上版好在哪"的 diff 就有数据了。
- **前端**：`RediagnoseButton`（只有作者本人 + 已出片才显示）→ POST 拿 jobId → 1.8s 轮询 → done 时 `router.refresh()`。刷新页面时若任务还在跑，按钮显示"诊断中…"并每 5s 自动刷新。`/watch/[id]` 与 `/api/videos/[id]` 都改成**只取 `status='done'`** 的那条，否则重诊断期间卡片会消失。

```powershell
# worker 单独重启（web 不用动）
pwsh -File scripts\restart-worker.ps1   # 日志落 logs\worker.log
```

实测（2026-12-30）：`POST /api/diagnosis` → 202 `queued` → worker **1.5 秒**跑完 → `GET` 返回 `done` + 结论；`video_metrics` 1 行 → 2 行（历史保留生效）；连续提交两次拿到同一个 `jobId` 且第二次 `reused=true`；同一视频 shallow 诊断行数始终 1 条；未登录 401 / 诊断别人的片 403 / 不存在的 jobId 404 / 造 30 条 deep 后返回 402 额度文案，全部符合预期。

截图：`design/v4-rediagnose.png`（诊断卡下方的「重新诊断这条片」+ 免费额度说明）。

### 三·十四、每版对比 + 下一步改什么（PRD 11.8.5 第三步，免费版也有）

上一刀把每版指标存住了（`video_metrics` 留最近 10 条），这一刀把"存住"变成"看得见"：

- **`buildDiff()`**：拿上一版 metrics 和这一版比 15 个能确定性复算的数字——总时长、镜头数、平均每镜、最长一镜、每分钟镜头数、镜长离散度、偏暗/过曝/发灰/不动/变化过猛镜头数、全片平均亮度、平均明暗差、静音时长、黑场帧。每个数字带 `direction`（越大越好/越小越好/没有好坏），只在方向明确的指标上判 `better / worse / same`，其余显示"—"。
- **解决了哪条、又冒出哪条**：按两版命中的规则 id 做差集，翻成中文（`RULE_LABELS`：S1 首镜太长 … S14 有镜头几乎不动）。`changed` 判据是镜头数、时长、镜长任一项变了——没变就直说"同一版重复诊断，结论不会变"。
- **`buildPlan()` 出"下一步改什么"**：按 `新出现的问题 → 剩下按严重度 → 没过的命题约束` 排队，最多 3 步，每步带 `action / target / why`；全绿时给"下一版拍什么"的方向（结构已稳，换内容），不留空。
- 前端在"两个动作"下面插两段：**这一版比上一版**（绿/橙染色的对比表 + 已解决/新出现标签 + 一句话结论）、**下一步改什么**（带序号的执行清单）。没有上一版时显示"这是这条片的第一版指标，改完再诊断就有对比"。样式是 `polish.css` 第 20 段。

```powershell
# 造一条"改过一版"的演示片：v1 单镜 10s → v2 三镜 2/2/1.5s（走真实 analyzeVideo 两遍）
pnpm --filter @repo/worker exec tsx src/dev/demo-diff.ts
```

实测（2026-12-30，演示片 `d23f4122-2473-493b-8f8b-ed173ca39af5`）：v1 命中 `S10 一镜撑整片 / S14 有镜头几乎不动 / S8 中间有黑场`，v2 命中 `S2 镜长太平均 / S6 相邻亮度断开`；对比结论 **变好了 · 解决 3 条、新出现 2 条**，数字上「最长一镜 10→2s、偏暗镜头 1→0、平均明暗差 0→78、黑场帧 1→0」标绿，「镜长离散度 0→0.13」标橙；计划给出 2 步（先做出快慢差 → 修相邻亮度断开）。同一版重复诊断（`0823e0e3`）则如实显示"结构一模一样"，计划仍给 2 步，不会假装有变化。

截图：`design/v5-diff.png`（桌面 1280 宽）、`design/m-diff.png`（390 宽手机）。

注意：这次改动之前写进库的诊断结果没有 `diff / plan` 字段，页面对老数据不显示这两段；点一次「重新诊断这条片」就会补上。

### 三·十五、诊断 → 学习指路（看出来的问题，直接接到该学的卡）

新手最常问的一句是"我知道它平，但不知道去学哪块"。这一刀把诊断结果和学习内容接起来：

- `apps/web/content/diagnosis-links.ts`：`RULE_LINKS` 把 16 条规则 id 指到 L1 知识卡（`/learn/<slug>`）和术语（`/glossary#<id>`），每条带一句"为什么指到这里"。光线类（偏暗/过曝/发灰）L1 没有整张卡，只指术语（光圈 / 构图）；静音、黑场这两条暂时没有可去的地方，`cardSlug` 和 `termId` 都留空，不硬凑。
- 诊断卡：每条问题下面多一行「这条去学：L1-5 单镜头叙事入门｜术语 · 匹配剪辑 + 一句理由」。问题按索引对齐 `result.rules`（`buildDiagnosis` 里 problems 就是 hits 的前三条，顺序一致）。
- 反向指路：`/learn/<slug>` 页脚多一段「看片诊断会指到这张卡」，列出映射到这张卡的规则中文名，说明「片子被诊断出这几条时，问题下面会跳回这里」。

实测：演示片（命中 S2 / S6）的问题 1 指到 `L1-5 单镜头叙事入门 + 术语 匹配剪辑`，问题 2 指到 `术语 光圈`；`/learn/l1-5` 显示「镜长太平均 / 忽快忽慢没理由 / 首镜太长 / 短到看不清 / 结尾收不住 / 切得太碎 / 一镜撑整片」7 条规则；`/learn/l1-2` 显示「有镜头几乎不动」。所有目标链接 `/learn/l1-1..l1-5`、`/glossary#t-*` 均 200。

截图：`design/v6-learnlink.png`（诊断问题下的指路行）、`design/v6-learn-back.png`（学习卡页脚的反向引用）。

### 三·十六、诊断完成 → 站内消息（片子改完自己会来说一声）

前十五步的问题：用户点完「重新诊断这条片」只能干等，跑完了如果不回到那个播放页，就永远不知道自己改得怎么样。这一步把结果推进「消息」：

- worker 侧：`apps/worker/src/jobs/diagnosis-job.ts` 在 `analyzeVideo()` 返回后往 `notifications` 插一行（表本来就在 schema 里，M2 起启用，不用加迁移）：`type='diagnosis_done'`，`payload` 里放 `videoId / videoTitle / jobId / verdict / solved[] / introduced[] / problems / summary`。只在这条"用户自己点了重新诊断"的路径发，出片时的自动诊断不打扰。
- 读接口：`POST /api/notifications/read`，body `{ids?: string[]}`——传了就只标这几条，不传就全部标已读，只动 `userId = 当前登录用户` 的行。
- `/messages` 页（server component）：按时间倒序列最近 50 条，顶部显示条数与未读数；每条是「诊断完成 + 对比结论徽章（比上一版好/退步/一样）+ 时间 + 《片名》诊断跑完了 —— summary + 解决 N 条 / 新出现 N 条 / 还剩 N 条」，两个按钮：`看对比与下一步`（跳 `/watch/<id>#diagnosis`，诊断卡加了锚点，点开即已读）、`回到播放页`。另有「全部标为已读」。
- 入口：桌面左栏「消息」从占位按钮变成真链接，右上角带未读角标；桌面顶栏加一颗铃铛（有未读时右上角红点）；手机底部 Tab 把原来占位的「我的」换成「消息」，未读时图标右上角有红点。
- 未登录访问 `/messages` 只显示一句说明 + 登录按钮，不报错。

实测：以 `e2e72586@test.local` 登录 → `POST /api/diagnosis {videoId:0823e0e3…}` 返回 202 `jobId=3ed565ee` → worker 1.44s 跑完 → `notifications` 落一行 `diagnosis_done`、`read_at` 为空、summary 为「这一版和上一版的镜头结构一模一样（同一版重复诊断）…」→ 左栏「消息」角标显示 1，`/messages` 列表一条未读（橙色左边框 + 实心点）。

**顺手补的一个口子：仅自己可见真的只有自己能看。** 之前首页、刷片、专题都按 `visibility='public'` 过滤，但 `/watch/<id>` 没拦，拿着链接照样能播。已在 `app/watch/[id]/page.tsx` 加一道门：`visibility === 'private' && 当前用户 !== 作者` 直接 `notFound()`。实测把两条「对比演示」片改成 `visibility='private'` 后：匿名 `/watch/<id>` → **404**，作者本人 → **200**，`/`、`/reels`、`/topic` 三个列表页都不再出现该片。

截图：`design/v7-messages.png`（桌面消息页）、`design/m-messages.png`（手机消息页）、`design/v7-home-noprivate.png`、`design/v7-reels-noprivate.png`（演示片设为私密后的首页与刷片）。

### 三·十七、可见性做进界面（发布时选 + 作者事后改）

三·十六收尾时只能靠改库把片子设成私密，这一步把它做成产品功能：

- `POST /api/videos` 多收一个 `visibility`：`public`（默认）或 `private`，其它值直接 400「可见性只能是 public 或 private」。建片时原写死的 `visibility: "public"` 改成用户选的值。
- 创作台「开拍 · 交一条」在标题/创作说明下面多一块「谁可以看」：两张卡片式单选，公开（进首页信息流和刷片，专题里也能被推荐）/ 仅自己可见（只存在你的账号里，随时可以再改成公开），选中态是橙色描边 + 淡橙底。
- `PATCH /api/videos/[id]`：作者自己改可见性，`where id = ? and author_id = 当前用户`，不是作者返回 403「只能改自己的作品」。
- 播放页作者视角多一条虚线框：「仅自己可见 · 只有你拿着链接能打开，不进首页和刷片」+「改成公开」按钮（公开时反过来显示「改为仅自己可见」），点完 `router.refresh()`。
- `GET /api/videos/[id]` 也加了同一道门：私密片对非作者返回 404，免得接口比页面还好用。

实测（新建一条 `visibility=private` 的片子 `9f80e872…`，worker 6.3s 出片 1080×1920 5.5s）：
匿名 `/watch/9f80e872…` → **404**、匿名 `GET /api/videos/9f80e872…` → **404**、匿名 `/`、`/reels`、`/topic` 均不出现该片；作者本人 `/watch` 与接口均 **200**；`PATCH` 改成 `public` 后首页立刻出现、匿名 `/watch` 变 **200**，再改回 `private` 又恢复 **404**；非作者 `PATCH` → **403** 且库里值未变；`visibility:"unlisted"` / `"secret"` 一律 **400**。

截图：`design/v8-upload-visibility.png`（桌面创作台的「谁可以看」）、`design/m-upload-visibility.png`（手机版）、`design/v8-visrow-private.png`（作者视角的私密提示行）。

### 三·十八、原片直传对象存储（火山引擎 TOS）

本机磁盘只是"工作区"（ffprobe / ffmpeg 必须读盘），**系统记录换成了对象存储**：

- 配置在 `scripts/env.local.ps1`（已被 `.gitignore` 忽略，不入库），`env.ps1` 末尾会自动 source 它：
  `STORAGE_DRIVER=tos`、`TOS_BUCKET`、`TOS_REGION`、`TOS_ENDPOINT`、`TOS_PUBLIC_BASE`、`TOS_ACCESS_KEY_ID`、`TOS_ACCESS_KEY_SECRET`。
  **把 `STORAGE_DRIVER` 改回 `local`（或整段删掉）就退回纯本地**，代码里 `storageDriver()` 会自己判断，不需要改任何调用方。
- 浏览器直传：`POST /api/uploads/presign?filename=&size=&mime=` 拿 15 分钟预签名 PUT（key 形如 `uploads/<userId>/<assetId>.mp4`）→ 浏览器 PUT 到桶 → `POST /api/uploads/commit` 由服务端 HEAD 查大小、ffprobe 直读预签名 URL 读时长、跑三道风控后入库。文件**完全不过 Next**。
- 桶保持私有，读走 302：`/api/media/[assetId]` 先看本地有没有，没有就 302 到预签名 URL（Range 由 TOS 处理，`<video>` 拖进度正常）。老的 `POST /api/uploads`（服务端中转）保留为兜底，落库后把本地临时文件删掉。
- worker：出片前 `materialize(storageKey)` 把远端原片拉回本地再喂 ffmpeg；成片 mp4 / HLS / 封面仍写本机。
- CORS 已配在桶上（允许 `http://127.0.0.1:3000` 与 `http://localhost:3000` 的 GET/PUT/POST/HEAD/DELETE）；换域名要记得补。
- 成本看板里的存储口径在 `tos` 模式下自动改成 TOS 前缀统计（`uploads/`、`avatars/`、`profile-covers/`、`shotplans/`），`outputs/` 仍算本地。
- 验证：`pnpm exec node scripts\check-tos.mjs`（32 项：权限、签发、PUT、commit 校验、302 与 Range、中转兜底、对象存在性、清理）。

### 三·十九、外观皮肤（整站换色）与手机版「我的」入口

原来「皮肤」只有头像那 6 款（`components/avatar-picker.tsx`），`packages/shared/src/tokens.ts` 里的主题皮肤是**死代码**：`data-skin` 没人写，`skinStylesheet()` 没人调，所以点皮肤只会换头像。v47 接上线：

- **变量表**：`packages/shared/src/tokens.ts` 里 3 套免费皮肤（`noir` 夜场放映 / `film` 胶片暖调 / `paper` 极简纸张），每套给全站点真在用的调色板（`--bg / --s1 / --s2 / --s3 / --ink / --ink2 / --ink3 / --line / --line2 / --accent / --accent-2 / --btn-hi / --btn-lo / --gold`）加叠加层三段（`--overlay`、`--accent-rgb`、`--glass`、`--hi`）。
- **注入**：`apps/web/lib/skins.ts` 把 token 编译成 `html[data-skin="x"]` 的样式块（特异性 0-1-1，压得住 `:root` 的 0-1-0），`app/layout.tsx` 在 `<head>` 内联、并在 `<html>` 上直接写 `data-skin`，首屏就是目标皮肤，不会闪一下再变色。
- **落库**：`users.skin`（迁移 `0018`），`PATCH /api/auth/me {skin}` 收 code；`/me` 页新增「外观」卡（`components/theme-picker.tsx`），点了先本地打 `data-skin`（立刻变色）再写库，失败回滚。
- **浅色皮肤不留黑块**：css 里原来写死的 `rgba(244,242,238,…)` / `rgba(255,90,44,…)` / `rgba(255,255,255,0.0x)` / 深色十六进制已批量改成变量（`scripts/refactor-theme-vars.mjs`、`refactor-theme-overlay.mjs`、`refactor-theme-accent.mjs`，一次性脚本，已跑完）。首屏 `.hero` 是「图 + 深色遮罩」，里面的字固定常亮，跟皮肤无关。
- **手机版导航**：底部 Tab 从「首页/专题/开拍/精选/消息」换成「首页/专题/开拍/精选/**我的**」——手机原来没有「我的」入口（≤600px 会把顶栏图标按钮全收掉）。消息改由顶栏铃铛承担（≤600px 不再隐藏），积分胶囊与「退出」在手机上收进「我的」页。顺带钉死 tabbar 行高（`grid-auto-rows:minmax(0,1fr)`），52px 的开拍键不再把标签顶出条外。
- 验证：`pnpm exec node scripts\check-theme.mjs`（47 项：选择器、6 套皮肤、会员锁、即时生效、刷新后仍在、首页/精选/专题跟随、手机 Tab 有「我的」、铃铛在、质感层跟着皮肤换、8 种封面版式落到作品页、手机上竖排回落），截图落在 `design\v47-theme-*.png` 与 `design\v48-*.png`。

### 三·二十、会员皮肤 / 质感层 / 作品页封面版式 8 种（v48）

v48 把 15.3.1 里「皮肤包含的东西」补齐到能跑的状态：

- **会员皮肤 3 套**：`mono` 黑白 / `neon` 雨夜霓虹 / `news` 报纸，仍在 `packages/shared/src/tokens.ts` 的 `SKINS` 里，`tier: "pro"`。`skinStylesheet()` 遍历 `SKINS`，加一套就自动出 `html[data-skin="…"]` 块，不用改 CSS。
- **支付没接通时的闸门（两层）**：`PATCH /api/auth/me {skin}` 里 `skin.tier === "pro" && me.tier !== "pro" && me.role !== "admin"` → 403「这是会员皮肤，支付还没接」；前端 `theme-picker.tsx` 对非会员的会员瓦片加 `.locked` 灰色态 + 「会员」角标，点了跳 `/pro` 而不是静默失败。**管理员/会员本人可以换**，方便内测与截图。
- **质感层（--texture）**：`body::after` 原来写死一层 SVG 噪点（不透明黑，浅色皮肤用它会糊一层灰）。现在改为 `opacity: var(--texture-opacity)` + `background-image: var(--texture)` + `background-size: var(--texture-size)`，每套皮肤给自己的纹理：noir/film/news 用不同密度颗粒，paper 用 28px 一格稿纸细线，mono 用网点（halftone），neon 用青/洋红两团雾。全是 CSS 背景值，不额外请求图片。
- **作品页封面版式 8 种**：`apps/web/lib/cover-layouts.ts`（`c1` 标准 / `c2` 大字压边 / `c3` 题签 / `c4` 双栏 / `c5` 编号票根 / `c6` 主色横条 / `c7` 细线框 / `c8` 竖排题名），排版规则在 `apps/web/app/covers.css`（类名 `.coverhead.cov-cN`，颜色全走变量，所以 8 种版式在 6 套皮肤下都成立）。挂在**作者**身上（`users.cover_layout`，迁移 `0019`），`/watch/[id]` 按作者的选择渲染，别人打开你的片子看到的就是这个版式；只改顶部标题区，不动视频、不动封面图。窄屏（≤720px）竖排自动回落横排，标题字号任何情况 ≥ 20px。
- 选择器：`/me` → 「外观」里三组 —— 整站配色·免费、会员皮肤、作品页封面版式·8 种；都是点了先本地生效再 `PATCH`，失败回滚 + 出提示。
- 验证同上一条命令（47 项，含「普通用户换会员皮肤 403」「乱传版式 400」「票根编号 N° 1234 真的显示」「手机竖排回落」）。

### 三·二十一、`/pro` 皮肤墙 + 背景纹理可单独挑 + 浅主色皮肤对比度修复（v49）

v49 把 15.3.1 里最后两处「写在需求里但没接上」的补完，顺手修掉改皮肤时暴露的可读性 bug：

- **`/pro` 皮肤墙**：`apps/web/components/skin-wall.tsx`（client）横滑 6 张 `.skinwall-card`（`scroll-snap`），卡内用几条色块拼迷你界面（底色/面/主色/字色），一眼看出这套皮肤长什么样。点**免费**卡 → 先 `document.documentElement.dataset.skin = code` 立刻变色，再 `PATCH /api/auth/me {skin}`，成功 `router.refresh()`，失败回滚 + `.skinwall-msg` 提示；点**会员**卡（非会员非管理员）→ 只回一句「支付还没接通」，不假装能买。进页面 `useEffect` 把「在用」那张滚到眼前（默认停第 1 张会让人以为自己是夜场放映）。会员 3 套**恒带「会员」签**（管理员解锁也不会被标成免费），免费套在非选中时带虚线「免费」签。`app/pro/page.tsx` 改成 `async`（`getCurrentUser()` 算 `canUsePro`），原「会员皮肤」段改名「会员头像」避免混淆。
- **背景纹理单独可挑**：`packages/shared/src/tokens.ts` 新增 `TEXTURES` 7 项 —— `auto` 跟随皮肤 / `none` 纯色 / `grain` 颗粒 / `grid` 稿纸 28px / `dots` 网点 / `glow` 双色光晕 / `diag` 45° 斜纹。`lib/skins.ts` 把 `html[data-texture="x"]` 块排在皮肤块**之后**（同特异度 0-1-1，靠顺序覆盖），`auto` 不产出规则。`layout.tsx` 写 `data-texture`，`users.bg_texture` 落库（迁移 `0020`），`PATCH /api/auth/me {bgTexture}` 非法回 400。`/me` 的「外观」多一组「背景纹理 · 可单独挑」，7 个瓦片用内联 `backgroundImage/background-size/opacity` 做真预览。
- **对比度 bug（改皮肤时暴露）**：黑白皮肤 `--accent:#F5F5F5` 近白，导致所有「贴在主色底上的 `color:#fff`」变成白字压白底 —— `.rail-cta`「开拍」几乎看不见、`.badge` 消息红点、`.cam-btn`、`.btn-primary`、`.node.now .node-dot`、`.c-chip.boost`、`.cover-y`、`::selection` 全中。统一改成 `var(--on-accent)`（每套皮肤各给一个：浅主色给深字、深主色给白字）。**约定：以后凡是主色底上的字，一律 `var(--on-accent)`，禁止写死 `#fff`。**
- 验证：`check-theme.mjs` 47 → **68 项**，新增「`/pro` 见 6 卡 + 3 锁定」「会员 3 套恒带会员签」「管理员点「黑白」就地换色」「7 个纹理瓦片」「点网点 → `data-texture=dots` 且 `body::after` 是 radial-gradient」「点纯色 → opacity 0」「黑白皮肤下开拍键字色 ≠ 底色」；截图 `design\v49-*.png`（4 张）。
### 三·二十二、播放器外观跟着皮肤走（v50）

15.3.1 里「皮肤包含播放器外观」原来是空话（`.player` 只吃了描边和圆角两个变量）。v50 补成真的：

- **三件套变量**：每套皮肤在 `tokens.ts` 里多给 `--player-frame`（外壳底色渐变）/ `--player-edge`（描边）/ `--player-glow`（聚焦时的主色发光）。夜场是深黑渐层 + 橘光，胶片是米纸渐层 + 赭石光，极简是白灰渐层 + 蓝光，黑白是纯灰阶无彩，霓虹是紫黑 + 洋红，报纸是纸色 + 墨线。
- **外壳**：`polish.css` 新增 `.playershell`（430px 居中、8px 内衬、`calc(var(--r)+8px)` 大圆角、`background: var(--player-frame)`、`1px solid var(--player-edge)`），`:focus-within` 时叠 `0 0 0 3px var(--player-glow)`；`video.player` 在里面去掉自带描边、`accent-color: var(--accent)` 让系统控件的主色尽量跟皮肤。手机（≤600px）内衬降到 6px。
- **接线**：`components/hls-player.tsx` 与 `/watch/[id]` 的 mp4 兜底分支都把 `<video className="player">` 包进 `.playershell` —— HLS 和 mp4 两条路外观一致，不会一路有外壳一路没有。
- 验证：`check-theme.mjs` 68 → **71 项**，新增「外壳存在且里面还是原生 `video.player`」「夜场 vs 极简的外壳底色不同」「描边也跟着皮肤不同」；截图 `design\v50-watch-player-paper.png`。
### 三·二十三、个人主页主题 + 背景纹理（v51）

15.3.1 的最后一块 —— 以前「皮肤」只作用于 `<html>`，所以**访客打开你的主页，看到的是访客自己的皮肤**，作者挑什么都没用。v51 把主页做成「作者的房间」：

- **作用域变量表**：`lib/skins.ts` 新增 `profileStylesheet(selector = ".pskin")`，把同一批 `SKINS` / `TEXTURES` 编译成 `.pskin[data-skin="x"]` / `.pskin[data-texture="x"]`，跟全局块同特异度、靠"后出现"只在子树里生效。皮肤只有一处定义，页面里多一个作用域不多一份色值。
- **接线**：`/u/[id]` 多 select 作者的 `skin` / `bgTexture`，整页包一层 `<div className="pskin" data-skin data-texture>` 并内联这份样式；`me.css` 里 `.pskin` 给 `background: var(--bg)`、`::before` 铺 `--texture`（`background-size/opacity` 全走变量）。访客自己的顶栏、侧栏、底部 Tab 仍是自己的皮肤，只有主页这块换脸。
- **两个必须显式补的继承坑**（都是实测出来的）：
  1. **颜色不走变量继承**：`body` 的 `color` 早按访客皮肤算成了近白，`.pskin` 只换变量是换不动文字的 —— 必须 `.pskin { color: var(--ink) }`，否则「TA 公开的片子」这种标题变成白字压白纸。
  2. **封面是固定深色遮罩**：`.me-cover::after` 写死 `rgba(12,12,14,…)`，所以封面里的名字/数据必须常亮。做法是在 `.me-head` 里就地重定义 `--ink/--ink2/--ink3/--line` 四层，里面所有用变量的元素自动翻，不用逐个写死。
- **顺手修掉的浅色皮肤黑带子**：`.me-tabs` 吸顶条原来写死 `rgba(10,10,11,.82)`，黑白/报纸/极简这些浅色皮肤下变成一条黑带；改成 `var(--glass)`，每套皮肤自带对应玻璃底。
- 验证：`check-theme.mjs` 76 项，新增「主页套上作者的皮肤容器」「访客自己的皮肤没变（整站还是夜场）」「主页底色/主色跟着作者」「主页纹理听作者的（稿纸横线，`::before` 是 `repeating-linear-gradient` 且 opacity 1）」—— 这一组是**用第二个账号当访客**跑的，真测了"访客看到的不是自己的皮肤"。截图 `design\v51-profile-paper-grid.png`、`design\v51-profile-paper-grid-mobile.png`。
### 三·二十四、交片表单的草稿自动保存（v52）

需求 F-5.11「一键开拍 + 草稿自动保存」的后半截：分镜稿那块（`ShotPlan`）早就自己存了，但**标题、说明、可见性、风格、四维标签一刷新就没了**。v52 把这块补上：

- **只存文字与选择，不存文件**：素材已经在对象存储里，存本地没意义；存的是 `{ title, description, visibility, styleCode, tagPick, at }`，键 `qj_upload_meta_v1`，700ms 防抖写入。
- **回来时问一句，不擅自盖掉**：进页面读到草稿就在标题下面弹一条「上次写到一半：<标题> · 12-31 19:52 存的」，两个按钮「接着写 / 丢掉」。不自动回填，是因为从 `/upload?from=<videoId>` 补交进来时，自动回填会和旧稿打架。
- **删空就不弹**：五项都空着就把键删掉，不给人一个空壳草稿；交片成功也删，下一条从干净表单开始。
- **踩到的坑（首帧把草稿抹了）**：保存的 `useEffect` 依赖 `[title, description, …]`，挂载时会**先跑一次**，那时 state 全是空值 —— 700ms 后把刚读到的草稿写成空 → 删掉。表现是「草稿条还在，点接着写却什么都没回填」。修法是一个 `skipFirstSave` ref 把挂载那次整个跳过（不是靠「读过草稿了」的标记，那个在 effect 顺序里已经提前为真）。
- 验证：`check-theme.mjs` 76 → **83 项**，新增「标题框能输入」「写了标题就自动存进本地草稿」「回来时弹草稿条」「条上有接着写/丢掉两个选择」「点接着写标题填回来」「点完草稿条收起」「草稿清掉后不再弹」——真打字、真刷新、真点击。截图 `design\v52-upload-draft.png`。
### 三·二十五、一键开拍：三个空拆出分镜（v53）

需求 F-9.3。以前新手进创作台，第一眼是一张空的分镜表（景别/运镜/时长/动作四列），不知道该填什么 —— 这是「10 分钟从 0 交第一支片」最硬的一道门。

- **只问三个空**：谁 / 在哪 / 什么情绪。填完点「帮我拆分镜」，按模板拆出 1 镜 8 秒 / 2 镜 12 秒 / 3 镜 14 秒三档，**总长一定在 15 秒以内**（默认 3 镜：全景固定 5s 交代空间 → 近景推 5s 情绪浮上来 → 特写固定 4s 落点）。
- **是规则拼装，不调模型**：三个空填进固定句式，稳定、即时、零成本；**提示词不在这里生成** —— 每套工具写法不同（`content/tools.ts` 里 7 种），生成与复制仍交给下面分镜稿那套逻辑，不重复一份。
- **怎么落进分镜稿**：`QuickShoot` 把稿交给 `/upload`，页面把 `ShotPlan` 的 `key` 加一，让它带着 `initialPlan` 重挂一次。**不能只改 prop** —— `ShotPlan` 里 `applied` 是 ref，挂载后只认一次 initialPlan，改 prop 不会重放。
- **三步图示**：卡片底部固定三格「在这儿拆好分镜、复制第一镜的提示词 → 切到你常用的 App 生成 → 回来按镜序回填、交片拿诊断」，不占单独页面。
- **顺带修掉的真 bug**：手机 390 宽下整页能横滑 4px —— `.main` 在 ≤600px 收到 `padding: 0 16px`，但 `.topbar` / `.path` / `.styles` 还挂着 `-20px` 负边距，左右各顶出去 4。在同一个断点里把这几个的负边距改成 `-16px`。这条是脚本先测出来的（`documentElement.scrollWidth - clientWidth` = 4），不是肉眼看出来的。
- 验证：`check-theme.mjs` 83 → **94 项**，新增「三个空都在（谁/在哪/什么情绪）」「能拆出 3 镜」「总长压在 15 秒内」「给了三步图示」「写进分镜稿后 3 镜且动作都填好」「三镜合计 ≤15 秒」「每镜都生成了可复制提示词」+ 手机三项（三个空竖排、三步竖排、不横向溢出）。截图 `design\v53-quick-shoot.png`、`design\v53-quick-shoot-mobile.png`（390×900）。
### 三·二十六、草稿收尾：素材一起回来 + 入口角标（v54）

v52 只存了文字，还剩两件把「断点续作」做完整的事，这次一起收：

- **已传镜头也进草稿**：`MetaDraft` 多一个 `rows: DraftClip[]`，存的是 `{ name, asset, inSec, outSec }` —— 素材本体在对象存储里，这里只记 `asset.id` 和入出点，所以恢复不用重传。读的时候只认带 `asset.id` 且 `durationSec > 0` 的记录，坏数据当没传过，绝不会恢复出一排点不开的空槽。
- **入口角标「还差 N 镜」**：新组件 `components/draft-badge.tsx`（纯客户端）。分子是有动作的分镜稿（`dy_shotplan_v1`），分母是已回填的段数（草稿里的 `rows`），差值 >0 就在**左栏开拍按钮**上挂一枚小胶囊、**手机中置开拍钮**上挂一枚数字角标。判定口径和交片时一致：只有真写了动作的镜头才算「规划过」。
- **壳子不重挂，所以不能只读一次**：`AppShell` 挂在 layout 里，客户端路由切换不会重挂组件 —— 角标要在 `usePathname()` 变化时重算，另外监听 `focus` / `storage` / `visibilitychange`，从创作台改完草稿切回来才跟得上。
- **不请求服务端**：两个键都在本机，这个角标零后端成本；未登录不渲染（`user` 为假时直接不挂）。
- 验证：`check-theme.mjs` 94 → **100 项**，先往 localStorage 塞「3 镜稿 + 只传了 1 段」，再断言「首页入口写还差 2 镜」「草稿条写明已传 1 镜」「接着写后镜头列表恢复 1 段 1080×1920」「标题一起回来」「手机开拍钮角标是 2」「清掉后角标与提示条都消失」。截图 `design\v54-home-draft-badge.png`、`v54-upload-resumed-clip.png`、`v54-home-draft-badge-mobile.png`。
### 三·二十七、术语浮层铺开 + 手机不顶宽（v55）

F-9.1 的浮层早就有了（`lib/glossify.tsx` 把正文里命中的术语换成 `TermTip`），但只挂在知识卡详情页；这次把它铺到「看得见行话」的另外两处，并修掉浮层把手机页面顶宽的真 bug。

- **铺开范围**：`/learn` 列表的卡片摘要（每段最多标 2 个）、诊断卡（`result.headline`、每条问题的证据与原因、每条改法的动作、参考片的 why、卡底那句「不做越轴/不做景别与机位判定」）。两处都是服务端组件，`glossify` 只产出 RSC 元素，前端不多带整份词典。
- **真 bug：浮层把 390 宽的页面撑到 476**。原来 `.term-tip` 是 `position:absolute` 贴着触发词走，词落在行尾时卡片右半边直接溢出视口；更糟的是**溢出本身会让移动端布局视口跟着变宽**（`window.innerWidth` 390 → 476），所以「先量再夹」的补救也失效 —— 量到的是已经撑开的宽度。
- **改法**：卡片改成 `position:fixed`，坐标由组件在 `useLayoutEffect` 里按触发词的 `getBoundingClientRect` 算，左右夹进 `[12, innerWidth-12-width]`，上下不够就翻到词的上方。`fixed` 不参与滚动区计算，页面宽度就不再被它带动；首次渲染先 `visibility:hidden` 量尺寸，量完再显形，不会闪一下。
- **顺带**：滚动也会收起浮层（`fixed` 之后卡片不会跟着词走，留着反而对不上）；正文从 `--text-xs`（11.5px）提到 13px，`看的时候` 那行 12.5px —— 手机上一屏半时小字太吃力。
- 验证：`check-theme.mjs` 100 → **110 项**，新增 10 项：列表摘要里有浮层、知识卡可点术语 ≥4、点开标题正确、有解释、底部能去 `/glossary`、`aria-expanded` 跟着变、Esc 能收，以及手机三项（点词出卡、卡片 l=78 r=378 落在 390 视口内且 `scrollWidth-clientWidth ≤ 1`、正文字号 13px）。截图 `design\v55-term-tip.png`、`design\v55-term-tip-mobile.png`、`design\v55-learn-list-terms.png`。
### 三·二十八、M2 收尾：两条端到端验收 + 撞车假警报（v56）

M2 的最后两条（片段回填 + 服务端拼接、AI 结构化反馈 v1）功能早已在跑，缺的是**能一键复跑的验收**。这次补齐，并修掉验收时撞出来的真 bug。

- **`scripts/e2e-smoke.ps1` 从「跑通打印」升级成「16 项断言」**：真跑 ffmpeg 造 720×1280 3s 与 1080×1920 2s（带音轨）两段，第二段回填 `0.5→2.0`，走真实投稿 → worker 拼接，断言链路每一环：接口总时长 4.5s（服务端按入出点算，不是拿素材原长）→ 成片 4.52s → 归一化 1080×1920 → `clips` 表存住 `0,,` 与 `1,0.5,2` → 成片 h264 + aac 48kHz → Range 返回 206 → 播放页写明「2 段」「裁 0.5s → 2s」。任何一条红，脚本退出码 1。
- **新增 `scripts/check-diagnosis.mjs`（24 项格式对照）**：造 4 段不等长素材（3.0 / 1.2 / 0.6 / 2.4，故意忽快忽慢），等**自动**浅诊断跑完（F-10.12 人人都有，不抢 POST 免得撞车），再逐条比对 `DiagnosisResult` 的口径：镜头数、每镜 `start/dur`（镜长曲线的数据源）、能复算的平均镜长、headline 里的节奏结论、问题 ≤3 且带「证据 + 为什么 + 严重度」且证据指到镜号/时间码、改法 ≤2 且以动词开头并能对应到问题、参考片三要素、`checks` 逐项打勾、规则 id 可复算、`plan` 有步骤、首版 `diff=null`。脚本末尾主动打印「景别分布 / 命题语义关键词」两项**未落地**的原因（11.8.6 划给深度版），避免格式对照变成自嗨。
- **顺手修真 bug：诊断行被自己的清理逻辑删掉，界面假报「诊断失败」**。worker 的「只留最新一条」原本会把同片所有浅版行删光，包括**正在排队/跑的**那行 —— 用户点「重新诊断」正好和自动诊断撞车时，`GET /api/diagnosis/<jobId>` 变成 404，前端直接显示「诊断失败」，而成片其实已经有结论了。改法：清理只删 `done` / `failed` 的行；真的被更新的一版取代时接口返回 **410 + `superseded`**，`RediagnoseButton` 把它当「已更新」并 `router.refresh()`，不再显示失败。
- 顺带记一笔坑：老测试账号有「每天 5 条上传」额度，`check-diagnosis.mjs` 默认**现注册一个新号**，避免被自己的额度挡住（要复用某个号就传第二个参数）。
- 回归：`check-theme.mjs` 仍 **110/110**，`e2e-smoke.ps1` **16/16**，`check-diagnosis.mjs` **24/24**，`pnpm -r typecheck` 干净，生产构建已重建（web + worker 都已重启）。

### 三·二十九、用户处置：禁言与封禁（v57）

M4 那句「用户与内容处置（禁言、下架、封禁）」里，下架早就能做（举报 → 转 private），**禁言和封禁一直只有字段没有动作**。这次把处置这条链路做成能点、能验、能追责的样子。

- **数据**：`users` 增三列（迁移 `0021_slimy_wendigo.sql`）—— `mute_until`（禁言到期时刻）、`banned_at`、`ban_reason`。时间存时刻而不是布尔，是因为「禁言 3 天」必须自己到期，不能等人来手动解。
- **口径（写死在 `lib/dispose.ts`，所有接口共用一套判定）**：
  - 禁言 = **只掐互动**（评论 / 点赞 / 收藏 / 举报），看片、学习、投稿照旧；被拦时 403，话术带「到 01-03 21:24、还剩 3 天」，不是干巴巴一句「无权限」。
  - 封禁 = **连登录一起停**：`/api/auth/login` 403（说清是「被封」而不是「密码错」）、此人全部会话删掉（旧 cookie 下一次请求就是 401）、公开作品转 private（封了号内容不能还挂着）。
  - 取消自己以前的赞 / 收藏**仍然放行** —— 否则禁言期间连「撤销」都做不了，记录会一直挂着。
- **接口**：`POST /api/admin/users/[id]/dispose`（`mute` / `unmute` / `ban` / `unban`，禁言天数只认 1/3/7/30，理由 ≤200 字）+ `GET` 查单人状态；每次动作写 `audit_logs`（`user_mute` / `user_unmute` / `user_ban` / `user_unban`，记操作人而不是被处置的人）。管理员不能被封、也不能封自己，避免一个人把后台锁死。
- **后台**：`/admin` 新增「用户处置」面板（`components/admin-people.tsx`）—— 最近 20 个账号，显示角色 / 正常或已封禁 / 禁言到期 / 公开作品数 / 注册时间，按钮是「禁言 3 天」「禁言 7 天」「封禁」（要填理由）「解除禁言」「解封」。封禁按钮走 `btn-danger`，解封后明说「作品仍是 private，要上架请逐条恢复」，不搞一键全放出来。
- **验收**：新增 `scripts/check-dispose.mjs`（**31 项**，只打接口 + 查库，不看页面）：基线能评论能点赞 → 普通用户调处置接口拿 403 → 天数/动作非法被 400 → 禁言后评论/收藏/举报全 403 且带 `daysLeft` → 取消旧赞仍 200 → 读评论不受影响 → 解禁后立刻能说话（不用重新登录）→ 造一条公开作品再封禁，验它变 private、会话清零、旧 cookie 401、登录 403、管理员不能封自己 → 解封能重登 → 四次动作全进 `audit_logs` 且操作人正确；末尾顺手把人审队列也闭环一遍（举报 → `GET /api/admin/moderate` 队列里能看到 → 下架转 private → 恢复回 public），所以这 31 项也把 M1「内容审核后台最小版」的队列 + 下架 + 恢复一起验了。
- 记一笔坑：`psql -c` 在 Windows 走系统代码页，**参数里带中文会被当成 GBK 打回来**（`invalid byte sequence for encoding "UTF8": 0xd1 0xe9`）。所以脚本里的 SQL 一律用 ASCII（作品标题写成 `dispose-check`），中文只走 HTTP 请求体的 JSON。
- 回归：`check-theme.mjs` **110/110**，`check-dispose.mjs` **31/31**，`pnpm --filter @repo/web typecheck` 干净，生产构建已重建、web 已重启。截图 `design\v57-admin-people.png`、`design\v57-admin-people-mobile.png`。

### 三·三十、播放器自适应画幅：横屏片不再塞进竖框（v58）

用户原话：「作品详情页，播放器能不能自适应啊？有些是 9:16，有些视频是 16:9 的。」查下来是**两层都写死了竖屏**：

- **前端**：`polish.css` 里 `.player{max-width:430px;max-height:74dvh}`、`.playershell{max-width:430px}` —— 不管成片是 16:9 还是 9:16，一律套「手机大小」的框。横屏片进去就被缩成缩略图，上下留黑边。
  - 新 `apps/web/lib/frame.ts` 的 `fitFrame(width,height)`：横屏 → `min(100%, 880px)`，把内容列用起来；竖屏/方形 → `min(100%, 430px, calc(74dvh * ar))`，还是原来那个「手机大小」，但高度也纳入预算。`ratioLabel` 用 gcd 化成 `9:16` / `16:9`。
  - `components/hls-player.tsx` 增 `shellStyle` / `wide` 两个 props，外壳 class 变 `playershell wide`；`app/watch/[id]/page.tsx` 的 HLS 与 mp4 两条分支都吃 `fit`，播放器下补一行 `.frame-note`（`1920×1080 · 16:9 横屏`），「镜头构成」的 `输出规格` 也从写死的 `1080×1920` 改成真实尺寸。
  - `polish.css`：`.playershell .player{max-height:none;height:auto}`（宽度已经按画幅 + 74dvh 预算算过，再压高度只会补黑边）、`.playershell.wide{max-width:min(100%,880px)}`。
- **上游更关键（真根因）**：worker 的归一化把**一切素材**压进 `1080×1920`，所以库里根本没有横屏成片 —— 前端再自适应也只看到 9:16。这次把画幅做成「**由第一段素材决定**」：
  - `ffmpeg.ts` 新增 `Canvas` / `PORTRAIT_CANVAS`(1080×1920) / `LANDSCAPE_CANVAS`(1920×1080) / `canvasFor(clips)` / `isLandscapeCanvas()`，阈值 `LANDSCAPE_AR = 1.15`（1:1 及接近方画幅仍走竖屏）。`normalizeArgs(clip,out,canvas)` 的 `scale/pad` 换成 canvas 尺寸，其余镜头照旧「等比缩放进画幅 + 黑边补齐」，**不裁切**。
  - `ABR_LADDER` 拆成 `ABR_PORTRAIT` / `ABR_LANDSCAPE` 两组三档（横屏 1920×1080 / 1280×720 / 854×480），`hlsArgs(input,outDir,hasAudio,canvas)` 按画幅挑档 —— 不这样改，横屏 mp4 会被 HLS 重新 pad 成竖屏，播放器看到的 intrinsic 还是竖的。
  - `jobs/concat.ts` 从「边 probe 边归一化」改成**先 probe 全部**再定 canvas，并把 canvas 返回给 `jobs/render.ts`；`buildAbr(videoId, source, hasAudio, canvas)` 与 `coverArgs(video,out,canvas)`（竖屏 360×640 / 横屏 640×360 封面）都跟着画幅走。`videos.width/height` 本来就是 `probe(output)` 的结果，所以库里的记录自动跟着变，前端 `fitFrame` 取到的就是真实画幅。
- **验收**：新增 `scripts/check-frame.mjs`（**20 项**）。每次现造 1920×1080 与 1080×1920 两条素材（新注册账号避免撞「每天 5 条」额度）→ 走真实投稿 → 等 worker 出片 → 断言入库尺寸与成片尺寸（㉑ 横屏素材出 1920×1080、㉒ 竖屏素材出 1080×1920）→ 再用 headless Edge + CDP 在桌面 1280×1000 与手机 390×900 两个视口量 `.playershell` / `video` / `.frame-note` / `.out-spec`：横屏桌面宽度 664（> 430、≤ 880）、比例 1.743、挂 `wide`；手机横屏占满 358；竖屏桌面仍 416×726、比例 0.562；两边标注与「输出规格」都写真实尺寸。
- 踩坑两条：① **旧 worker 进程会抢任务** —— `tsx src/index.ts`（非 watch）残留进程跑的是旧代码，横屏片仍出竖屏；查 `Get-CimInstance Win32_Process ... CommandLine -match 'src/index.ts'` 只能看到 watch 那一个，要先按 `worker` 关键字全杀再单起。② 验收脚本自己两处不严谨已修：`.fbfoot` 会抓到诊断卡的说明（给「输出规格」加独立类 `.out-spec` 精确选择），以及竖屏样本原先靠查库取「最新的竖屏片」会取到同一条、现在两个样本都现造。
- 回归：`check-frame.mjs` **20/20**，`pnpm -r typecheck` 干净，生产构建已重建，web + worker 均已重启（`/api/health` 200 `db:up`）。截图 `design\v58-frame-wide.png`（桌面 16:9，播放器铺到 664 宽）、`design\v58-frame-wide-mobile.png`（手机 16:9）、`design\v58-frame-mobile-portrait.png`（手机 9:16）。

### 三·三十一、封面默认横屏 + 交片时自己设封面（v59）

紧接 v58：播放器能按画幅自适应了，但封面还两处不顺 —— 成片封面裁的是「按画幅双口径」的 360×640 / 640×360，信息流卡位却是 4:5、9:16，横封面进去两侧被裁；用户也没法自己挑封面。用户原话：「封面默认横屏。上传作品的时候可以设置封面！」

- **封面口径统一 16:9**（`apps/worker/src/ffmpeg.ts`）：`COVER_W=1280` / `COVER_H=720`，`coverArgs(video,out,atSec=1)` 改 `scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720` —— 竖屏片取画面**中间**那一横条，不补黑边（黑边在卡位上更难看）。原 `coverArgs(...,canvas)` 的 360×640 / 640×360 双口径作废，`jobs/render.ts` 调用处跟着改成不带 canvas。
- **交片时设封面**（两条路，任选）：
  - **抽帧秒数** `coverTimeSec`：0–60 秒、一位小数，`apps/web/app/api/videos/route.ts` 的 `parseCoverTime()` 做 0–60 钳制 + 脏数据回落默认 1 秒（**绝不因封面参数拦交片**），worker 再钳到 `[0, durationSec-0.1]`。
  - **传自己的图** `coverAssetId`：新接口 `POST /api/uploads/image?filename=cover.jpg`（`apps/web/app/api/uploads/image/route.ts`）只收 `image/jpeg|png|webp`（否则 415）、≤8MB（否则 413），走 `saveUploadStream` + `publishUpload` 落 `videoAssets(kind="cover")`，**不占视频条数/秒数额度**；worker 侧 `coverImageArgs(image,out)` 把用户图同样压成 1280×720。`coverAssetId` 必须是本人名下且 `mime image/*`，否则静默忽略回落抽帧。
  - 优先级：`payload.coverImageKey`（用户图）> `coverArgs(成片, coverAt)`。
- **创作台 UI**（`apps/web/app/upload/page.tsx`）：「创作说明」之后新增「封面（默认横屏 16:9）」区块 —— 220px 的 16:9 预览（有图显示图，无图显示「出片后从第 N 秒抽一帧 / 16:9 · 1280×720」）、「上传封面图（选填）」与「改回自动抽帧」按钮、秒数输入（`0.5–60`，`step 0.5`）。提交体带 `coverAssetId` 或 `coverTimeSec`。
- **卡片位全部改横**（`apps/web/app/proto.css`、`polish.css`）：`.thumb` 4/5→16/9、`.hcard-media` 4/5→16/9、`.reel` 9/16→16/9、`.wcard-media` 4/5→16/9、`.fwthumb` 9/12→16/9；`.hcard` 148px→**200px**，手机（≤600px）收 168px，一屏能露三张。`.me-thumb` 与精选墙本来就是 16/9，没动。
- **验收**：新增 `scripts/check-video-cover.mjs`（**18 项**）。造 1920×1080 + 1080×1920 两条素材和一张 1200×1200 方图 → 新号投 5 条片，断言：①有封面文件；②③默认封面 1280×720 且 `image/jpeg`；④`coverTimeSec=2.4` 的 md5 与默认**不同**；⑤仍 1280×720；⑥竖屏片封面也是 1280×720；⑦自定义图单独上传落 `kind=cover`/`image/png`；⑧自定义图封面 md5 与两者都不同；⑨方图被压成 1280×720；⑩传 `.txt` 得 415；⑪不存在的 `coverAssetId` 被忽略、回落抽帧且与默认同 md5。再用 CDP 量首页：桌面 `.hcard`/`.reel`/`.thumb` 全部 `ar=1.778`、`imgNatural=[1280,720]`、`object-fit:cover`；手机 390 上 `.hcard` 168 宽、`.reel` ar=1.778。
- 踩坑：① 命名别撞车 —— 仓库里已有 `scripts/check-cover.mjs`，那是「用户主页背景图上传」的老脚本，新脚本叫 `check-video-cover.mjs`。② `next build` 残留进程（`next ... build` 与 jest-worker 子进程）会一直占着 `.next`，构建/重启时把 `next start` 挤掉，症状是 `/api/health` 直接拒连；重启前先按 `next*build` + `jest-worker` 把这类进程清干净。
- 回归：`check-video-cover.mjs` **18/18**，`pnpm -r typecheck` 干净，生产构建已重建，web + worker 均已重启（`/api/health` 200 `db:up`）。截图 `design\v59-cover-home.png`（桌面首页三格已是 16:9 横封面）、`design\v59-cover-mobile.png`（手机首页卡片）、`design\v59-cover-upload.png`（创作台封面区块）。
- 历史封面重刷：`apps/worker/src/dev/refresh-covers.ts` —— 把已发布成片的封面按新口径重抽一次（输出仍是 `covers/<videoId>.jpg`，即 `videoAssets` 里 cover 那条的 `storageKey`，**不用改库**，页面刷新即生效）。本次跑了 **30/30 成功**，全部 1280×720；抽帧秒数钳到 `[0, duration-0.1]`（比 1 秒还短的片子自动落到 0 秒）。只处理本地有成片 mp4 的条目，不去 TOS 拉整条片子。用法：`pnpm --filter @repo/worker exec tsx src/dev/refresh-covers.ts [--dry] [--at 3] [<videoId>]`。
- 留白：① `/watch` 顶部海报取的是 16:9 封面，竖屏片会出现「海报横、播放器竖」的观感差异 —— **已定：不做竖版海报**（按用户决定）；② 历史作品的封面已按上面的脚本统一成 16:9，新投稿走 v59 的抽帧/自传图。

### 三·三十二、刷片流：全屏上下滑 + 双击点赞 + 半屏评论 + 分享（v60）

需求 M3 那条的原话是「刷片流基础版：全屏上下滑 + 双击点赞 + 半屏评论 + 分享（按时间倒序，不做推荐算法）」。开工前先确认了一件事：`/reels` 已经有了，但它是**创作精选网格**（`CuratedGrid`，按互评推荐 + 最新排序，带 tab/风格筛选/搜索），不是刷片流。硬把它改成全屏滑动会毁掉筛选能力，所以刷片流是一个**新路由 `/feed`**，`/reels` 保持原样。

- **取数**（`apps/web/lib/feed.ts`）：`fetchFeedPage(offset,limit,viewerId)` —— `status='published' and visibility='public'`，`order by coalesce(published_at,created_at) desc, id desc`，偏移分页（多取一条判 `hasMore`）。登录用户额外批量查 `likes` 填 `liked`。投影里带 `outputAssetId`（成片 mp4，支持 Range）、`coverAssetId`（没成片时当图看）、`width/height`（画幅标注）、`likeCount/commentCount`、`topicTitle`。
- **接口**：新增 `GET /api/feed?offset=&limit=`（`app/api/feed/route.ts`，`force-dynamic`），返回 `{ok, items, hasMore, nextOffset}`。
- **点赞改成「目标态」**（`app/api/reactions/route.ts`）：原来只有「切换」（toggle），双击会连点两次 → 第二下把赞取消，所以加了 `want?: boolean`：传了就按目标态写库（已是目标态就 no-op、不写库、也不校验禁言），返回 `liked:true` 与库里真实 `likeCount`；**不传 `want` 仍是原来的切换语义**，老调用方零影响。
- **刷片组件**（`apps/web/components/swipe-feed.tsx`）：`scroll-snap-type:y mandatory` + 每屏 `100dvh` 做上下滑；只播当前这屏（切屏时上一屏 `pause()` 并回 0）；单击延迟 268ms 判播放/暂停、268ms 内第二下算双击点赞（乐观 +1，服务端回值再校正）；右栏 点赞/评论/分享/详情；评论半屏 sheet（`62dvh`）读 `GET /api/videos/[id]/comments`、发 `POST`，发完+1 并给积分提示；分享在触屏端用 `navigator.share`（用户取消不提示），桌面端直接 `clipboard.writeText(origin+/watch/<id>)` 并 toast「链接已复制」；滑到倒数第二屏自动 `GET /api/feed` 续页（去重追加）；到底有「到头了 + 去创作精选」屏。埋点 `feed_view/feed_swipe/feed_like/feed_comment/feed_share`（已进 `lib/track.ts` 与 `/api/events` 白名单）。
- **样式**（新文件 `apps/web/app/feed.css`，`layout.tsx` import）：`.feedwrap` `position:fixed; inset:0; z-index:60` —— 直接盖住底栏与侧栏，等于进了一个独立播放页；`.feedvideo` `object-fit:contain`（横片竖片都整条可见，黑底承担留白）；进度角标挪到顶部右侧、toast 也在顶部，不压左下信息区。
- **入口**：首页「创作精选」标题行加「刷片流」（`.sec-feed`），`/reels` 头部加「刷片流」胶囊（`.curated-feed`）；底栏 5 格**没动**（feed 自己盖住，不需要第 6 格）。
- **验收**：新增 `scripts/check-feed.mjs`（**35 项**）。①首屏 8 条、②`hasMore/nextOffset` 对、③严格发布时间倒序、④两页不重复、⑤第二页时间在第一页之后、⑥只有 published+public、⑦每条都有画面、⑧未登录 `liked` 全 false；⑨`want:true` 点赞 +1、⑩重复点不取消、⑪再取流带 `liked:true`、⑫不传 `want` 仍是切换、⑬⑭⑮评论能发能读且 `comment_count` 跟走；⑯铺满视口、⑰一屏=容器高、⑱`scroll-snap` 生效、⑲`contain`、⑳右栏在视口内、㉑进度 1/N、㉒滑一屏停第二屏（偏差 0px）、㉓进度 2/N、㉔㉕双击爆心且计数 +1、㉖再双击不取消、㉗评论弹层 `ratio=0.62`、㉘有遮罩、㉙弹层里发出一条、㉚分享拿到 `/watch/<id>`、㉛有 toast；㉜–㉟手机 390×900 上同样铺满、满高、视频不溢出、右栏不被切。截图 `design\v60-feed-desk.png`、`design\v60-feed-mobile.png`。
- 踩坑：① 桌面 Chrome 有 `navigator.share` 但没有可用目标，`await` 会直接抛 `NotAllowedError` —— 早期版本把它当「用户取消」静默 return，结果分享点了没反应；改成只有触屏端走系统分享、桌面一律复制链接，且只把 `AbortError` 当用户取消。② 测试断言别拿 `slide.getBoundingClientRect().top` 跟 0 比，顶部条有 52px，要跟滚动容器的 `top` 比。③ 验收会往真实作品上写赞和评论，跑完要按 `feed%@test.local` 清 `comments`/`likes` 并重算 `like_count`/`comment_count`。
- 回归：`check-feed.mjs` **35/35**，`pnpm -r typecheck` 干净，生产构建已重建，web 已重启（`/api/health` 200 `db:up`）。
- 留白：① feed 里播的是 mp4（`/api/media/<id>`），没走 HLS —— 首帧快、稳，但 1080p 流量比 HLS 大，后续可切 `master.m3u8`；② 双击只点赞不取消（取消走作品页或右栏再点一次），这是刻意与「双击误伤」权衡的结果；③ 不做推荐算法，按时间倒序是本期口径。

### 三·三十三、动态流：关注 / 推荐 两个 tab（v61）

M3 那条写的是「动态流（关注 / 推荐）+ 发布作品（视频 / 图集 / 文字）+ 评论 / 点赞 / 收藏 + 举报」。开工前先摸现状：`/following` 早就有了，但**只有关注半边**（我关注的人的新片，按发布时间倒序）；推荐半边完全没有，也没任何「你可能认识的人」入口。所以这轮补推荐，并把两边收成一页两个 tab —— 关注是「我认得的人」，推荐是「还没认识的人」，语义上本来就该并排。

- **推荐口径**（`apps/web/lib/discover.ts`）：不做协同过滤、不做画像，用 Hacker News 那套可解释公式
  `score = (点赞×3 + 互评×5 + 1) / (发布小时数 + 2)^0.7`，`order by score desc`；
  候选 = `status='published' and visibility='public'`，**登录用户再剔除「自己」和「已关注的人」**（`not exists (select 1 from follows f where f.follower_id = $viewer and f.followee_id = videos.author_id)`，推荐与关注不重复推同一个人）。匿名也能看，只是不剔除。
- **推荐作者**：同一条 score 按作者汇总（该作者最高分 + 作品数），给出「值得关注」一排，带 `FollowButton`，点一下这位作者就从推荐撤到关注 tab —— 两个 tab 因此形成闭环。
- **取数口**：新增 `GET /api/discover?limit=` 返回 `{items, authors, viewer}`，条目带 `likeCount/commentCount/publishedAt`，**让排序口径在外部能复算、能验收**（页面首屏不走这个接口，直接调 lib，少一跳）。
- **页面**（`apps/web/app/following/page.tsx` 重写）：`?tab=recommend` 切推荐，默认仍是关注；tab 条是「关注（带人数）/ 推荐 / 刷片」，`aria-current` + `.dtab.on` 高亮；未登录进「关注」给登录引导（但给「先看推荐」出口），未登录进「推荐」正常看。列表沿用 polish.css 里现成的 `.fwlist/.fwrow`，只新增 `app/dynamic.css` 补 tab 与 `.fauthor-n`（作品数）、`.fwtag`（命题标签）。
- **文案**：推荐页把公式直接写在页面上（「排序口径写死可复算：(点赞×3 + 互评×5 + 1) ÷ (发布小时数 + 2)^0.7」），并在每条片的 meta 里给一句「10 条互评 · 2 小时前交的」——「推荐」不能是玄学，用户能自己算为什么这条排在前面。
- **埋点**：新增 `discover_view`（已进 `lib/track.ts` 与 `/api/events` 白名单）；关注 tab 仍记 `following_view`。
- **验收**：新增 `scripts/check-discover.mjs`（**18 项**）：①匿名可看、②作品与作者都给、③用 JS 复算分数确认严格降序、④只推 published+public、⑤登录后不含自己的片、⑥不含已关注的人、⑦关注某人后他从推荐立刻消失、⑧他同时出现在关注 tab、⑨未登录关注页有登录引导与「先看推荐」、⑩推荐页写明可复算口径、⑪作者行有「＋ 关注」；⑫–⑯桌面 1280×900 三条 tab / 关注默认选中 / 不横向溢出 / 点推荐 URL 变 `?tab=recommend` 且高亮跟上 / 列表出片；⑰⑱手机 390×900 三条 tab 都在、不溢出、推荐态。截图 `design\v61-discover-desk.png`、`design\v61-discover-mobile.png`。
- 踩坑：① 推荐作者按 `user_id` 聚合是对的，但本地测试库里有多个同昵称账号（`端到端测试`），页面上会连着出现几条同名——别急着按昵称去重，那会把真实的不同账号合并。② `.sec-head` 是 flex + `baseline`，手机窄屏长标题会把「值得认识的作者」折成两行，改短标题（`值得关注`）比改全局 `.sec-title` 安全。
- 回归：`check-discover.mjs` **18/18**，`pnpm -r typecheck` 干净，生产构建已重建，web 已重启（`/api/health` 200 `db:up`）。
- 留白：① 推荐目前一次给一页（24 条），没有「加载更多」按钮（接口已支持 `limit`，续页留给下一步）；② 没有「不感兴趣 / 屏蔽」这类负反馈，也没有观看历史参与排序（库里没有 watch 表）；③ M3 那条还剩「发布作品（图集 / 文字）+ 收藏 / 举报的整体收口」未做，勾不能打。

### 三·三十四、发布作品：图集 / 文字两种新类型（v62）

M3 那条写的是「发布作品（视频 / 图集 / 文字）」，此前只有视频一条链路（选片段 → 进 worker → 拼接转码 → 出片）。图集和文字**没有渲染这一步**，交完就该是已发布，所以刻意不走 `/api/videos`，另开一条轻链路。

- **数据层**（迁移 `0022_daffy_invisible_woman.sql`）：`videos` 加 `kind`（`video` / `gallery` / `text`，默认 `video`，老数据全部照旧）与 `body_text`；新建 `video_images(video_id, asset_id, order_index)`，唯一索引 `(video_id, order_index)` 保证翻页顺序不打架。三种类型共用 `videos` 一张表，好处是点赞、互评、收藏、举报、标签、专题、置顶、推荐位全都不用复制一套。
- **接口**（`apps/web/app/api/posts/route.ts` + `lib/posts.ts`）：`POST /api/posts` 只收 `gallery` / `text`：
  - 图集 2～12 张，id 去重保序，**每张都必须是自己的、必须是 `image/*`**（混进视频素材作品页会出黑框）；第一张兼作封面；
  - 文字正文 40～5000 字（空行分段）；最多配 1 张封面，也可以不配；
  - 两种都直接 `status=published / moderation=pass / published_at=now`，不进 `render_jobs`；标题、可见性、标签、专题复用视频那套校验与写法（专题传错就当没传，不拦人）。
- **创作台**（`apps/web/app/upload/post/page.tsx`）：`/upload` 顶部加「视频 / 图集 / 文字」三个入口（`.posttabs`），图文台支持多选图（单张 ≤8MB，走现成的 `/api/uploads/image`）、缩略图前后挪位与删除、正文计数器、公开/仅自己可见；`?kind=text` 直接进文字表单。
- **作品页**（`watch/[id]/page.tsx` 按 `kind` 分支）：图集出 `.gal` 画廊（编号角标、点图开原图、手机两列）；文字出 `.textbody`（首字下沉、空行分段的 `<p>`，可带封面图）。两种都**不再出播放器、不再出「渲染中」轮询、不显示分镜稿/诊断/镜头构成**，统计行换成「N 张图」/「N 字」，右栏点赞收藏照旧可用。
- **列表兜底**：刷片流 `FeedItem` 增加 `kind` / `bodyExcerpt` / `imageCount`；没配图的文字作品整屏渲成 `.feedtext`（类型签 + 标题 + 摘要 + 「读全文 →」），图集在图右上给「图集 · N 张 · 点详情翻」角标；发现流和精选本来就只看 `published + public`，图文自动进池。
- **验收**：新增 `scripts/check-posts.mjs`（**25 项**）：①匿名 401、②三张图能传、③只给 1 张被拒、④13 个重复 id 去重后仍按「少于 2 张」拒、⑤正文 <40 字被拒、⑥图集发布成功、⑦别人的图不能发、⑧文字发布成功；⑨图集落库 kind/封面、⑩三张图按序进 `video_images`、⑪文字正文与封面落库；⑫⑬图集页出 3 格画廊且没有轮询、统计行换成「张图」；⑭⑮文字页出两段正文、没有 `<video>`；⑯⑰刷片流带 kind 与摘要；⑱发现流也收得到；⑲⑳私密图文不进公开流、拿链接 404；㉑–㉕桌面与手机两视口：图集 3 格不溢出、文字页无视频元素、创作台三个入口且图集默认选中、手机两列、正文 ≥14px。截图 `design\v62-gallery-desk.png`、`design\v62-text-desk.png`、`design\v62-upload-desk.png`、`design\v62-gallery-mobile.png`、`design\v62-text-mobile.png`。
- 踩坑：① psql 在 Windows 上带中文的 `-c` 会按 GBK 报 `invalid byte sequence`，清理脚本全部用 ASCII 条件（按 `email like 'post%@test.local'`）。② 图集「13 个 id」其实先去重成 1 张，验的是去重逻辑而不是张数上限——上限那条由 ⑥ 的 12 张以内覆盖。③ React SSR 会在文本间插 `<!-- -->`，断言 `图集 · 3 张` 之前必须 strip 注释，否则永远是 FAIL。
- 回归：`check-posts.mjs` **25/25**，`pnpm -r typecheck` 干净，生产构建已重建，web 已重启（`/api/health` 200 `db:up`）。
- 留白：① 图集封面按「首图裁 16:9」显示，没有单独的封面选择器（想换封面就调图序）；② 图文不能挂「命题」（promptId）也没有风格馆四维标签的 UI，只有接口支持 `tagCodes`；③ 图文不做额度限制（视频有每日条数/秒数额度），后续要跟视频口径对齐时在 `lib/posts.ts` 加一份。

### 三·三十五、「我的举报」：把处理结果摊给举报人看（v63）

举报以前是单向的：点了「举报」只回一句「已收到」，之后靠「这条片还在不在」猜结果。v63 补上回执——举报人能在自己名下看到每一条举报现在走到哪一步。

- **接口**：`GET /api/reports`（`apps/web/app/api/reports/route.ts` + 新增 `lib/reports.ts`）返回自己的最近 50 条，字段含 `reason` / `detail` / `handled` / `resolution` / `handledAt` / `videoTitle` / `authorName` / `commentExcerpt` / `targetState`。举报原因白名单改为 `lib/reports.ts` 单点定义，提交侧与列表侧共用一份（原来写死在路由里）。
- **拼装方式**：`reports.target_id` 是多态的（作品 / 互评），所以不 join，按类型分两批小查询再拼 Map：作品批取标题/封面/作者/可见性，互评批取正文与所属作品，最后按 `targetState` 归一成 `published` / `private`（已下架）/ `rejected`（评论已删）/ `missing`（对象已不存在）。
- **状态口径**（`reportStatus()`）：未处理 → 「排队处理中」；`resolution=removed` → 「已下架」；`ignored` → 「判定不违规」；`restored` → 「已恢复」。三种语气用同一套徽章样式（`.rpbadge.wait/.ok/.dim`），跟后台人审的 `remove/ignore/restore` 三个动作一一对应。
- **页面**（`apps/web/app/me/reports/page.tsx`）：顶部汇总「N 条记录 / N 条排队中 / N 条已下架 / N 条判定不违规」，下面每条一行：左 16:9 缩略图（带「片子 / 互评」角标）+ 右标题、状态徽章、作者、原因、举报时间与结案时间，互评举报额外显示被举报评论的摘要块，自己填的补充说明单独一行。样式放新文件 `app/reports.css`（不动别人正在改的 `polish.css`）。
- **入口**：`/me` 页原来只挂「我赞过与收藏的」那一行，现在并排加了「我举报过的与处理结果 ↗」。
- **验收**：新增 `scripts/check-reports.mjs`（**21 项**）：①未登录查接口 401、②未登录开页面 307 去登录；③举报作品成功、④24 小时内重复只记一次、⑤库里只有 1 行、⑥能查到且带标题与「排队中」、⑦原因与补充说明都在、⑧别人的举报串不进来、⑨落库 `video|false|-`；⑩举报进后台队列、⑪审核判下架、⑫举报转 `true|removed` 且作品转 private、⑬接口状态跟着变；⑭造互评靶子、⑮互评举报带「哪条片 + 摘要」、⑯判不违规、⑰评论仍 pass 且举报标 ignored；⑱`/me` 有入口；⑲⑳桌面两条记录两枚徽章正确、汇总行与摘要都在且不溢出；㉑手机缩略图 92px、标题 13px、不溢出。截图 `design\v63-reports-desk.png`、`design\v63-reports-mobile.png`。
- 踩坑：① `⑱` 一开始没带 cookie 抓 `/me`，拿到的是未登录页，永远 FAIL——受保护页面的断言必须带 cookie 抓。② 用文字作品当举报靶子最省事（交完即 `published`，不用等 worker 渲染），但这也意味着**图文作品同样能被举报**，这是有意的（三种类型共用 `videos` 行）。
- 回归：`check-reports.mjs` **21/21**，`pnpm -r typecheck` 干净，生产构建已重建，web 已重启（`/api/health` 200 `db:up`）。
- 留白：① 举报人不能撤回举报（后台只能按结案处理）；② 列表只给最近 50 条，没有分页；③ 处理结果不主动推通知（站内通知有 `notifications` 表，接一条「你举报的内容已处理」是下一步可选）。

### 三·三十六、数据看板补齐 DAU 与专题转化（v64）

需求 13 章要的两个口径此前一直是空的：看板只有「首页 4 指标 + 成长漏斗 + 产品健康度」，没有**日活**也没有**专题页往下走的那条路**。v64 把这两个口径按「人数」补齐，且每个数都能用肉眼复算。

- **DAU（`lib/admin-metrics.ts`）**：新增 `dau` 字段（`today / yesterday / avg / peak / series`）。口径是**按北京时间切天**（`created_at at time zone 'Asia/Shanghai'`）再 `count(distinct coalesce(user_id, meta->>'vid'))`——跟「事件条数」不是一回事，同一个人当天来十次只算一次。7 天桶在 JS 里补零（没数据的那天记 0，图上看得出断档，不留假高点），今天那根柱子高亮。
- **专题转化（三步，同一个人三级都算到）**：①打开专题页 → ②从专题页点开作品 → ③在挂专题的作品下留了互评。前两步靠新埋点 `topic_view` / `topic_open_video`（`components/topic-track.tsx`，`trackOnce` 防 StrictMode 双记；作品卡换成 `TopicWorkLink`，点击时带 `meta.topic`），第三步走库（`comments join videos where topic_id is not null and status='pass'`）——所以不需要设备指纹也能把三级串到同一个人。
- **看板（`components/admin-dashboard.tsx` + `app/admin.css`）**：分组顺序改成「首页 4 指标 → 活跃与增长（7 根 DAU 柱子 + 今日 DAU / 7 日均活跃两张卡）→ 专题转化 → 成长漏斗 → 产品健康度」。每张卡加了 `data-metric` 属性，验收脚本按属性取数，不靠中文标题猜。柱状图容器定高 62px，柱子用百分比高度撑（父层没有确定高度时百分比会算成 0，踩过）。
- **验收**：新增 `scripts/check-dashboard.mjs`（**16 项**）：①②③看板能开、DAU 卡与专题转化两个口径都在、分子分母写在卡下面；④⑤造一条挂专题的作品 + 一条互评（状态 pass）；⑥新来 4 个人（2 匿名 + 1 登录 + 1 投稿人）今日活跃正好 +4；⑦7 天桶 7 个数、今天那根 +4、别的天不动；⑧专题页→点作品 分母 +3 人 / 分子 +2 人；⑨点作品→互评 分母 +2 人 / 分子 +1 人；⑩百分比 = 人数相除（不是事件条数）；⑪分组顺序；⑫⑬真浏览器打开专题页与点开同题墙作品各记一笔；⑭⑮桌面 7 根柱子今天高亮、五个分组都在、不溢出；⑯手机 390 宽柱子收得进去、指标卡单列、不溢出。截图 `design\v64-dashboard-desk.png`、`design\v64-dashboard-mobile.png`。
- 踩坑：① 口径基线的「几个人」要把**投稿人也算上**（`/api/posts` 会给作者写一条 `video_submit`），一开始按 3 个人断言永远差 1。② 页面里不止一个 `.db-gtitle`（成本看板也用这个类名），断言分组数必须限定在 `.db-sec` 内。
- 回归：`check-dashboard.mjs` **16/16**，`pnpm -r typecheck` 干净，生产构建已重建，web 已重启（`/api/health` 200 `db:up`）。
- 留白：① DAU 只展示 7 天，没有 30 天窗口与「周同比」；② 专题转化按「全部专题合计」算，没拆到单个专题（要拆得给 `topic_view` 的 `meta.topic` 做分组，接口已带这个字段）；③ 活跃本身不含「打开过哪些页面」的细分，没有留存曲线（需要按天算 cohort，下一步）。

### 三·三十七、专题转化拆到每一期（v65）

v64 那条漏斗是「所有专题合计」，答不了运营真正要问的问题：**哪一期命题带得动人**。v65 把它拆开，看板「专题转化」下面多一张小表。

- **口径**（`lib/admin-metrics.ts` 的 `topicRows`）：每一期各算三个数——① 打开这期专题页的人；② 从这期专题页点开作品的人；③ 点开过、又在这期作品下留了互评的人（**必须是同一个人**：先把「点开的人」「评论的人」按专题存成两个集合，第三步求交集）。
- **为什么要求交集**：第一版拿「这期的评论人数」直接当分子，开发期数据里出现 `点开 1 人 / 互评 7 人 = 700%`。闭环比单个数字重要，所以现在第三步只认「点开过的那批人里评了的」。
- **没挂专题的数据不丢**：`meta.topic` 为空的打点落进「未挂专题」一行（历史数据与手滑都要看得见）；专题被删后残留的打点若三级都是 0，直接过滤掉，不给表格塞空行。
- **排序与截断**：按打开人数降序，同人数再比点开、互评，最多 8 行——运营一眼看到最热的那期，而不是被长尾淹没。
- **呈现**（`components/admin-dashboard.tsx` + `app/admin.css`）：`table.db-tp` 六列「专题 / 打开 / 点开作品 / 点开后互评 / 打开 → 点开 / 点开 → 互评」，行上带 `data-topic` 便于验收取数；窄屏（≤719px）字号与内边距收窄、标题列截到 9em，容器 `overflow-x: auto` 自己横向滚，不把手机页面撑破。
- **验收**：新增 `scripts/check-topic-funnel.mjs`（**13 项**）：①后台配两期专题；②两期各挂一条作品；③甲期行标题对得上；④甲期 3 打开 / 2 点开 / 1 点开后互评；⑤甲期 66.7% 与 50%（人数相除）；⑥乙期只有人看 → 0% 而不是空；⑦乙期没有点开的人 → `--`（无分母）；⑧同一个人评两条仍算 1 人（去重不是条数）；⑨没挂专题的打开数据落进「未挂专题」行；⑩按打开人数排序，甲期第一；⑪表头 6 列；⑫桌面表格画出来且不溢出；⑬手机 390 宽表格自己滚、页面不被撑破。截图 `design\v65-topic-funnel-desk.png`、`design\v65-topic-funnel-mobile.png`。
- 踩坑：① 第三步用「评论总人数」当分子会算出 700%（见上）；② 验收脚本清理必须连**打点**一起删——只删账号和专题会在看板留下「（专题已删除）」的空行；③ 截图要对着表格拍：它在看板下方，先 `scrollIntoView` 再 `captureScreenshot`，否则截到的是上面几组卡。
- 回归：`check-topic-funnel.mjs` **13/13**、`check-dashboard.mjs` **16/16**，`pnpm -r typecheck` 干净，生产构建已重建，web 已重启（`/api/health` 200 `db:up`）。
- 留白：① 只统计 7 天，没做「这一期上线首日 vs 次日」的对比；② 表格不显示每期的投稿数（在架作品数），要看内容密度仍得回到「产品健康度」那张卡；③ 没有「期 ↔ 作品」的下钻页，点行不能跳。

### 三·三十八、单期下钻与在架作品数（v66）

v65 的表能告诉你「哪一期带得动人」，但看到「打开→点开 100%」还是不知道**是被哪条作品打动的**；v66 补两件事：行可展开、多加一列「在架作品」。

- **在架作品**（`TopicRow.workCount`）：这一期手里有几条 `status=published and visibility=public` 的作品。有了它才能分清「命题冷」和「作品少」——打开 9 人、点开 1 人、在架 9 条，那是命题不抓人；在架 1 条，那只是没东西可点。「未挂专题」那行没有「一期」的概念，显示 `--`。
- **下钻**（`TopicRow.works`）：点专题名展开，列出这期的作品，每条报「点开 N 人 · 互评 M 人」。人数都是去重（`count(distinct 人)`），点开取 `events.name='topic_open_video'` 的 `target_id`，互评取该作品下 `status='pass'` 的评论人数，窗口同样是近 7 天。
- **排序与截断**：作品按「点开人数 → 互评人数」降序，最多 6 条——一期真有几十条时，看板要能一眼扫完；完整作品墙在 `/topic`，不是把墙搬进后台。
- **交互**（`components/topic-table.tsx`，唯一的客户端组件）：专题名是个 `<button aria-expanded>`，箭头 `▸ / ▾` 跟着转；点第二次收起。同时只展开一期，不叠一堆明细。「未挂专题」行不给箭头——它没有专题页，展开没意义。
- **样式**（`app/admin.css`）：`.db-tp-tog / .db-tp-arrow / .db-tp-row.on / .db-tp-detail / .db-tp-works`；展开行跟上面那行共用一块底色，读起来是一件东西；≤719px 时作品行改成两行排（徽标 + 标题一行，两个人数一行），不挤在 358px 里。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **20 项**，新增 ⑭ 在架作品数（甲 2 / 乙 1 / 未挂 `--`）、⑮「未挂专题」没箭头、⑯ 点开只出一行明细、⑰ 明细按点开人数排、⑱ 人数去重口径、⑲ 再点收起、⑳ 手机展开后页面不被撑破。截图 `design\v66-topic-drill-desk.png`、`design\v66-topic-drill-mobile.png`。
- 踩坑：① 表格改成客户端组件后，`<tr>` 上多了 `class` / `data-works`，验收原来用 `<tr data-topic="…">` 死匹配会一行都读不到（打印出 `[表格] []`）——正则改成 `<tr[^>]*?\sdata-topic="…">`；② 专题名前面有 ▸，`textContent` 会把箭头带进标题，比较前得剥掉；③ 展开明细也是 `<tr>`，但它没有 `data-topic`，按属性取行才不会把它当数据行。
- 回归：`check-topic-funnel.mjs` **20/20**、`check-dashboard.mjs` **16/16**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 明细里点作品名还不能直接跳到该作品页（后台看片要另开 `/v/` 地址）；② 不下钻到「具体是谁」，人只在聚合层；③ 只算近 7 天，没做单期上线首日的对比。

### 三·三十九、下钻里直接处置（v67）

v66 能看到「这条作品带进来 2 个人」，但看完还得去人审队列里翻它才能下架。v67 把看片和处置接到同一行：

- **作品名可点**：明细里的标题是 `/watch/<id>` 的链接，`target=_blank`、`rel=noreferrer`——后台看片在新标签打开，看板不跳走、展开状态也不丢。
- **就地下架 / 恢复**：每条作品右边一个按钮，走已有的 `POST /api/admin/moderate`（`kind:'video'`，`action:'remove'|'restore'`，admin/moderator 权限、写 `audit_logs`）。成功后 `router.refresh()`，**在架作品数当场减一/加一**，徽标也跟着变，不用刷新页面。
- **下架的不从列表消失**（关键修正）：v66 的 works 查询只取 `visibility='public'`，一条被下架就从明细里没了——既看不见「刚下的是哪条」，也点不回来恢复。v67 把查询放宽到 `status='published'` 全取、`visibility` 单独带出来：「在架作品」列仍只数 `public`，明细里 `private/unlisted` 的挂「已下架」徽标、按钮变「恢复」。
- **失败可见**：接口报错在表格上方出一条红字（`处置失败：…`），按钮在请求期间显示 `…` 并禁用，避免连点两次下架。
- **样式**：`.db-tp-wt`（链接 hover 变橙）、`.db-tp-off`（已下架徽标）、`.db-tp-act`（胶囊按钮，`on` 态是恢复）、`.db-tp-err`；≤719px 时明细列 `position: sticky; left: 0` + 列表宽 `calc(100vw - 34px)`——不这么做，作品名后面的两个人数和按钮会被 984px 的表宽推到屏幕外（手机截图里一度只看见标题）。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **24 项**，新增 ㉑ 链接指向 `/watch/<id>` 且新标签、㉒ 下架后库里 `private` + 徽标 + 在架数 2→1 + 按钮变「恢复」、㉓ 下架写进 `audit_logs`、㉔ 恢复回 `public` 且在架数回 2。
- 回归：`check-topic-funnel.mjs` **24/24**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 动作只有下架 / 恢复，没有「移出这一期」（改 `videos.topic_id`）与「置顶展示」；② 没有二次确认弹窗，靠动作本身可逆（恢复）+ 审计兜；③ 不显示作者与举报数，判断「该不该下」还得点进作品页。

### 三·四十、两步确认与「移出这一期」（v68）

v67 的按钮是「点一下立刻改前台」。一期里挂着十几条时，误点一下就下架了。v68 把两个动作都做成两步，并补上「这条挂错了专题」的出口：

- **两步确认（不弹窗）**：第一下只把按钮文案换成「确认下架 / 确认移出」并转红（`.db-tp-act.ask`），**不发请求**；4 秒内再点同一按钮才真正调用接口，超时自动复原（`CONFIRM_MS = 4000`，`useEffect` 清理定时器）。选按钮文案而不是 `window.confirm`，一是无头验收能断言，二是这套后台整体没有弹窗语言，突然弹系统对话框很跳。
- **移出这一期**：作品行右侧第二个按钮，走新接口 `POST /api/admin/topic-work`（`{videoId, action:'detach'}`，admin/moderator）。只把 `videos.topic_id` 置空，**作品本身不动**——仍 `status='published'`、`visibility='public'`，前台照旧能看，只是不再属于这一期。`audit_logs` 写 `topic_detach`，`detail` 里留 `topicId` / 专题标题 / 备注，事后能查「被挪去哪了」。
- **接口的幂等**：作品本来就没挂这一期时返回 `{detached:false, alreadyDetached:true}`，不写审计——重复点不会堆垃圾日志。
- **只在在架时出现**：已下架的行只留「恢复」，不给「移出本期」（先决定留不留，再决定挂不挂，两个动作别混在一行）。移出后该作品会从这一期明细里消失（明细按 `videos.topic_id` 归属），在架作品数当场减一，`router.refresh()` 不用手刷。
- **样式**：`.db-tp-acts`（两个按钮成组）承接了原先 `≤719px` 的 `order:4; margin-left:auto`，所以手机上两个按钮一起落到最后一行的右端（只给单个按钮设 order 会把它拆到两行）。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **28 项**，新增 ㉕ 第一次点下架只换文案且库里仍 `public`、㉖ 第一次点移出只换文案且 `topic_id` 还在、㉗ 移出后 `topic_id` 置空 + 该条从明细消失 + 在架数 2→1 + 作品仍 `public`、㉘ `audit_logs` 有 `topic_detach` 且 `detail->>'topicId'` 是原专题。脚本跑完会把次作挂回去再截图（否则截图里像「这一期只有一条作品」）。
- 回归：`check-topic-funnel.mjs` **28/28**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 只有「移出」，没有「加回这一期」或「改挂到乙期」的入口；② 确认态 4 秒，页面一滚走就复原，没做「全部撤销」；③ 移出不改 `published_at`，专题页的排序不会因为移出而变。

### 三·四十一、挂错期了能改挂（v69）

v68 只做了「移出」，移出之后想挂回去、或者发现一条作品本该在乙期却没有入口——只能去改数据库。v69 把挂靠关系补成套：

- **接口加 `attach`**：`POST /api/admin/topic-work` 现在收 `{videoId, action:'attach'|'detach', topicId}`。`attach` 先查目标期是否真存在（不信前端下拉）、再避开「挂到自己这一期」的空写库，然后只改 `videos.topic_id`，`visibility` / `status` / 审核态一律不动，写 `audit_logs` 的 `topic_attach`，`detail` 里同时留 `fromTopicId`（原来在哪期，可能为 null）与目标期的 `topicId`/`topicTitle`。两个动作合起来就是「这条作品在专题之间怎么流动」的完整流水。
- **明细里加「改挂…」下拉**：候选来自 `lib/admin-metrics.ts` 新增的 `topicOptions`（`status='open'` 的近 9 期，按 `active_date` 倒序，带日期做前缀便于区分同名命题）。候选里**剔掉本行所属的这一期**——`select` 自己一眼能看出在哪一期，留着「改挂到甲期」只会误导。
- **不叠第二步确认**：下拉本身就是「打开 + 选一项」两下，与 v68 按钮的两步确认相比已经够重；选完立刻回到占位项（`e.currentTarget.value = ""`），因为挂靠一变行就会重新渲染，留着上次的选中值会让人误以为「已经挂在这儿了」。
- **样式**：`.db-tp-move` 做成与旁边胶囊按钮同高同圆角（23px、`999px`、11px 字），`.db-tp-acts` 加 `flex-wrap` —— 手机上三个控件（改挂 / 下架 / 移出本期）挤不进一行时换行，也不撑破页面。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **32 项**，新增 ㉙ 移出后用 `attach` 从「没挂专题」挂回甲期（200 且 `topic_id` 回来）、㉚ 下拉不列自己这一期且停在占位项、㉛ 改挂到乙期后 `topic_id` 换边 + 作品仍 `public` + 审计 `topic_attach` 留着原专题、㉜ 重进后台：甲期在架 2→1、乙期 1→2，这条出现在乙期明细且下拉里能选回甲期。
- 回归：`check-topic-funnel.mjs` **32/32**、`check-dashboard.mjs` **16/16**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 只能挂到「还在开」的期，已截止/已下线的期挂不进去（当时是想防误挂，但复盘老片时就卡住了）；② 改挂不改 `published_at`，专题页里这条的位置不会跟着新期走；③ 没有批量勾选改挂，一期十几条要一条条点。

### 三·四十二、已下线的期也能改挂（v70）

v69 的下拉只取 `status='open'` 的期，理由是「防误挂」。但实际用起来第一个撞上的就是复盘：把一条老片挂回两个月前那期，那期早下线了，下拉里根本没有它，只能去改数据库。v70 把候选放开，代价是用「标注」替代「禁止」：

- **候选放开**：`topicOptions` 不再过滤 `status`，改成按 `active_date` 倒序取近 30 期（再多下拉就翻不动了），并把 `status` 一起带出来。
- **已下线的标出来**：`status !== 'open'` 的候选在文案后加「（已下线）」，选择照样可选 —— 判断权交回人手里，但一眼能看出这不是在开的一期。
- **接口本来就允许**：`attach` 只校验目标期存在（`/api/admin/topic-work`），从来没按 status 拦过，所以这次不用改服务端，只是把前端卡住的门打开。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **34 项**，多建一条 `status='closed'` 的丙期，新增 ㉝ 丙期出现在改挂候选里且文案带「（已下线）」、㉞ 改挂到丙期成功（`topic_id` 落到丙期，审计 `topic_attach` 记下 `fromTopicId` 是乙期）。
- 回归：`check-topic-funnel.mjs` **34/34**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 30 期是写死的上限，期数真的上百后要换成搜索式选择；② 已下线的期挂进去之后，专题页对访客的表现取决于专题页自己的过滤，看板这边不校验；③ 仍然没有批量勾选。

### 三·四十三、一期里一次收拾几条（v71）

v70 之前，一期十几条要收拾只能一条条点：改挂三次、移出三次、下架三次，中间还得靠眼睛记住点过谁。v71 在明细上方加了一条批量条，勾上几条，一次改挂 / 移出 / 下架。

- **勾选**：明细每行前面一个 checkbox，批量条左边「全选 / 已选 N 条」。勾选状态只属于当前展开的那一期，收起或换一行展开就清空（`useEffect(() => setPicked([]), [open])`）—— 这是刻意的：跨期保留勾选，第二次操作就很容易打到上一层心里想的那几条。
- **批量移出 / 改挂走后端一条请求**：`POST /api/admin/topic-work` 改成收 `videoIds: string[]`（上限 50，仍兼容单条 `videoId`），`detach` 只处理真的挂着专题的、`attach` 跳过已经在本期的，逐条写审计 —— 批量不是「一条 SQL 改完」，而是每一处变动都留一条 `topic_detach` / `topic_attach` 并带上 `fromTopicId`，事后能一条条倒查。
- **批量下架仍是串行 N 次**：后台的 `POST /api/admin/moderate` 只收单条。为了不为了一个批量入口去改那个被举报队列共用的接口（它会连带用户处置、人审队列的口径），前端串行发，失败的那条 id 拼进红字提示里 —— 串行的好处正是「哪条没成功」说得清。
- **两步确认一样不少**：「移出本期」「下架」第一次点只把自己换成「确认移出本期」「确认下架」（4 秒后回落），库里当时不动。
- **文案去掉了「批量」前缀**：按钮就叫「移出本期 / 下架」，靠位置（批量条里）区分对象。原因很直白：手机上「批量移出本期」五个字会把「批量下架」挤到第二行，孤零零一个灰按钮。批量条在 ≤719px 下改成按屏幕宽排（`width: calc(100vw - 34px)`，与明细沿用同一套），四个控件一行排得下。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **38 项**，新增 ㉟ 点全选后明细每条都勾上且 `data-picked=2`、㊱ 一次批量改挂把两条都换到乙期（一条请求、两条审计各留原专题）、㊲ 批量移出第一次只换「确认移出本期」文案且库里的挂靠一条没动、㊳ 第二次点下去三条一起解绑、作品仍 `public`、审计三条。脚本跑完把三条各挂回本位再截图。
- 回归：`check-topic-funnel.mjs` **38/38**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 明细只列前 6 条，第 7 条以后还勾不到；② 批量条在 0 勾选时三个动作都是灰的，没有「一条都没勾」的文字提示；③ 批量下架失败时只报 id 列表，没提供「重试失败的那几条」。

### 三·四十四、上线首日带进来几个人（v72）

表里的「打开」是从这期上线到现在的总数，它回答不了最要紧的那个问题：**新一期刚上线那天，到底有没有把人带进来？** 一期挂了十几天攒下 20 个人，和上线当天就来 18 个人，运营动作完全不一样。v72 把首日和之后分开算。

- **按生效日切**：`topics.active_date`（北京时间当天）是这一期的「首日」，事件发生日等于它的算首日，晚于它的算「首日之后」。切天用 `(created_at at time zone 'Asia/Shanghai')::date`，跟 DAU 那张卡同一口径。
- **必须按人做差集，不能拿两个计数相减**：同一个人首日来过、第二天又来，直接相减会把他算两次。所以 `topic_view` 这条查询从「数人头」改成「留是谁」，首日用另一组查询单独取人，之后 = 窗口内全量减掉首日那批人（互评同样处理）。
- **窗口盖不到首日就显示「—」，不显示 0**：常驻命题（`active_date` 为空）和上线早于近 7 天的期，首日本来就不在看板窗口里，显示 0 会被读成「首日一个人都没来」。这种情况格子里是 `—`，明细里写「上线首日不在看板窗口内（近 7 天），只算首日之后」。
- **表加一列「首日」，明细里给全貌**：表里只放「首日打开人数」这一个数（一眼扫哪期是首日爆的），展开后在批量条上方报「上线首日 打开 A · 点开 B · 互评 C｜首日之后 打开 D · 点开 E · 互评 F」。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **42 项**。甲期建期时给真实生效日（今天），三条打开都在今天 → 首日；再直接插一条 `created_at = now() - 1 day` 的打开（接口只写 now()），它必须落进「之后」。丙期建成 10 天前上线且已下线，首日格必须是 `—`。新增 ㊴ 甲期首日 3 人 / 打开合计 4、㊵ 窗口外的期首日 `—`、㊶ 丙期明细写明「不在看板窗口内」、㊷ 甲期明细「首日 打开 3 人」与「之后 打开 1 人」分开报。表头断言同步改成 8 列。
- 回归：`check-topic-funnel.mjs` **42/42**、`check-dashboard.mjs` **16/16**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 只有「按生效日那一天」算首日，没区分首日的高峰时段（几点进的人多）；② 首日之后是把剩余窗口拍平报总数，没有按天摊开成曲线；③ 「首日之后」的互评仍要求这个人首日之后点开过作品（与原来的三级交集口径一致），单纯来评论的人不算。

### 三·四十五、首日之后怎么衰减（v73）

v72 的「首日之后」还是一个拍平的总数，它分不清两种完全不同的局面：**首日爆完就凉**（之后一个人没来）和**持续有人回流**（一天来一个）。这两种在运营上要做的事相反，所以 v73 把它按天摊开。

- **一天一根柱子**：明细里在首日那行字下面加一条 7 天的柱状条，每根柱子的高度按当天打开人数与本周期内峰值成比例，柱子上标人数、下面标日期，最高的那天单独上色。
- **按天补零**：沿用 DAU 那张卡的 7 天桶（`series`），没有数据的那天是 0，柱高固定 2–3px 的残高，图上看得出断档而不是把两侧糊在一起。
- **人按天去重**：同一天打开两次算 1 人，跨天算两人 —— 跟看板其他人数口径一致，不混「次数」。
- **宽度收在左边**：`width: min(100%, 330px)`。第一版让它跟着 1180px 的表格摊开，7 根柱子散在整行、眼睛扫不动，也显得空。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **44 项**，新增 ㊸ 7 根柱子按天补零、今天 3 人最高、昨天 1 人、柱高随人数递减（量的是 `getBoundingClientRect().height`，不是在断言里重算比例）、㊹ 峰值只标一根且每根底下都有 `MM-DD` 日期。
- 回归：`check-topic-funnel.mjs` **44/44**、`check-dashboard.mjs` **16/16**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 只看「打开专题页」这一条，没画点开作品 / 互评的按天曲线（要画就得三条线叠在一起，先不铺开）；② 7 天窗口是全局的，期上线超过 7 天时更早的日子看不到；③ 柱子没有 hover 提示，人数靠柱上方那行数字读。

### 三·四十六、一天三条柱：人来了有没有往下走（v74）

v73 一天只有一根柱子（打开人数），它答不了最要紧的那个问题：**来了 3 个人，是不是都没点开作品？** 打开多而点开为 0 的期，运营要做的是改专题页的选题与作品排位；打开少但点开率高的期，要做的反而是把人拉进来。所以 v74 把「打开 / 点开作品 / 互评」三条画进同一天。

- **一天一组三根**：每组柱子里灰是打开、蓝是点开作品、绿是互评，组内三根共用同一把尺子（全局峰值 = 这 7 天三条中的最大人数），所以不仅看趋势，还能直接读出「打开 3 人里点开 2 人」这种比例。
- **图例只画一遍**：`.db-tp-legend` 绝对定位在柱状条左上角，写「打开 · 点开 · 互评」三个色点，不占表格宽度（手机上 390 宽还要留给作品名）。
- **数据口径与表里那几列一致**：点开用 `topic_open_video` 按人按天去重，互评走 `comments join videos.topic_id`、只算 `status='pass'`，跟「点开作品 / 点开后互评」两列同一批事件，不会出现图上是 2 人、表里写 3 人。
- **峰值只标高的一根**：全周最大那根（本次是今天打开 3 人）上色提亮，其余按系列自身颜色压暗；0 人那天退成 1px 残高，看出断档。
- **宽度再收一档**：`min(100%, 300px)`（v73 是 330px）。一天三根要更宽，收窄之后 7 组仍然挤在左边一小片，眼睛扫得动。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **45 项**。㊸ 改成读每组三根柱子的 `data-view`/`data-open`/`data-comment`：7 天补零、今天 3/2/1、昨天 1/0/0、前五天全 0，且打开柱高于点开柱、点开柱高于 0 人柱（量 `getBoundingClientRect().height`）；㊹ 改成 peak 只落在今天「打开」这一根 + 图例文字正好是「打开/点开/互评」+ 每根底下都有 `MM-DD`；新增 ㊺ 手机 390 宽下柱状条与图例都收在屏内（左边界 + 宽度不超过视口、图例不宽于柱状条）。
- 回归：`check-topic-funnel.mjs` **45/45**、`check-dashboard.mjs` **16/16**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 三条是并列柱不是折线，看不出「同一批人从打开到点开的转化」，要看转化还是上面那两个百分比卡；② 柱子上方只标打开人数，点开/互评的具体数字要读柱高（`data-*` 里有，但没有可见标签，怕一行挤三个数）；③ 7 天窗口仍是全局的，期上线超过 7 天时更早的日子看不到。

### 三·四十七、把带得动人的作品提到第 1（v75）

到这里看板已经能回答「哪一期带人、被哪条作品带进来、首日之后有没有衰减」，可最后一步是断的：**看到某条片子在带人，却改不了它在专题页的位置。** 明细里只有下架、移出、改挂，全是「拿掉」，没有「往前放」。v75 补这一格。

- **库上多一列**：`videos.topic_rank`（integer，null = 没手排）。迁移 `0023_loose_wolfsbane.sql`，只有一句 `ALTER TABLE "videos" ADD COLUMN "topic_rank" integer;`。为什么不用现成的 `pin_position`：那是作者主页的置顶位（1–3、按 `author_id` 唯一），语义和「在某期专题墙里的先后」不是一回事，共用会让两处互相打架。
- **接口加两个动作**：`POST /api/admin/topic-work` 收 `action: "top" | "unrank"`（一次一条，admin/moderator）。`top` 先把同期**其余**手排位整体 `+1`，再把自己置 1 —— 一人一格，不会两条并列「第 1」；已经在第 1 的再点返回 `already`、不写审计。`unrank` 清成 null，回到「按数据排」。两个动作都写 `audit_logs`（`topic_rank` / `topic_unrank`，detail 里留 `fromRank`），和移出/改挂一个口径。
- **挂靠一变就清排位**：`detach` 与 `attach` 现在顺手把 `topic_rank` 置 null。作品换了期，上一次的「第 3 位」在新一期里没有意义，留着会变成看不见的脏顺序。
- **专题页真的换位**：`/topic?t=<id>` 的同题墙排序改成 `topic_rank asc nulls last → boost_until desc → published_at desc`，并在卡片右上角挂「运营第 N 位」。后台提的位如果读者那边看不到，这功能就只是自娱自乐。
- **看板抽屉里**：每条在架作品多一个「提到第 1」（已在第 1 时变「已在第 1」且禁用）与「取消手排」，手排过的作品名后带橙色「第 N 位」徽标；明细排序改成「手排过的按排位在前，没排的按点开人数」。
- **位置刻意排在最后**：两个新按钮放在「下架 / 移出本期」之后。第一版放在了最前，结果验收脚本里按下标取「下架」的那一堆老断言全部点到了「提到第 1」——`㉕ 第一次点下架只换确认文案` 拿到的按钮文字是「已在第 1」。处置动作的位置不该被新功能挪走。
- **验收**：`scripts/check-topic-funnel.mjs` 扩到 **50 项**，新增 ㊻ 每条在架作品都有「提到第 1」且手排前没有徽标、㊼ 点下去这条顶到明细第一条 + 库里 `topic_rank=1` + 审计一条、㊽ 专题页同题墙同步换位且卡片挂「运营第 1 位」、㊾ 再提另一条时上一条自动让位到第 2（库里正好 1 和 2）、㊿ 取消手排后徽标消失、回到按点开人数排、专题页也不再标位次。
- 踩坑：React 服务端渲染会在文本节点之间插 `<!-- -->`，所以「运营第 1 位」在原始 HTML 里是 `运营第 <!-- -->1<!-- --> 位`，断言前要 `.replace(/<!--.*?-->/g, "")` 再匹配，否则永远匹配不到、变成假绿。
- 回归：`check-topic-funnel.mjs` **50/50**、`check-dashboard.mjs` **16/16**，`pnpm -r typecheck` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 只能「提到第 1」，不能拖成任意顺序（真要做就得给整套排位一个排序面板）；② 排位只管专题页同题墙，刷片流 / 精选 / 首页推荐不受影响；③ 取消手排不做位次归并（留空洞），反正排序只认相对大小。

### 三·四十八、同题墙那排筛选，从「点了没反应」变成真的筛（v76）

v75 之后 `/topic` 的同题墙上有一排 chip：最新提交 / 最多互评 / 推荐位 / 只看三镜以内。它们是 `<span>`——**看着能点，点了什么都不发生**。一排假按钮比没有更糟：访客按了「最多互评」，页面毫不动静，会以为这站坏了。v76 把它们接成真的服务端筛选。

- **排序交给 URL**：`?sort=latest|comments|boost`、`?short=1`，服务端 `orderBy`，刷新和分享都保持同一视图（不做客户端状态，访客按浏览器后退也不会露出不一致的墙）。
- **三种排序的口径**：最新 = `coalesce(published_at, created_at) desc`（还没发布时间就用创建时间，草稿转发布那一刻也不会掉到队尾）；最多互评 = `comment_count desc` 再看发布时间；推荐位 = `boost_until desc nulls last` 再看发布时间。同分的都退到发布时间，不会因为并列而顺序乱跳。
- **「三镜以内」按分镜稿段数算**：`jsonb_array_length(coalesce(shot_plan, '[]')) between 1 and 3`。**没填过分镜稿的一律不算**——不知道几条镜头就不猜，宁可少显示，也不能把 5 镜的长片塞进「三镜以内」骗人。
- **两维可叠加且不互相清掉**：`hrefWith()` 用 `URLSearchParams` 保留另一维参数，所以勾着「三镜以内」再换排序，筛选还在；chip 上是 `<Link>`，选中态走 `data-on="1"` + `aria-current`。
- **手排位永远压过排序**：`orderBy` 第一位仍是 v75 的 `topic_rank asc nulls last`，所以运营提到第 1 的那条，访客换成「最多互评」也照样在第一。运营的位不该被筛选冲掉。
- **标题行说清当前视图**：`sec-sub` 写成「N 条作品 · 只这一期 · 最多互评 · 三镜以内」，不让访客猜自己现在看的是什么排序。
- **空态分两种话**：筛选后为空时说「这一期还没有三镜以内的作品（分镜稿没填的也算不出来）。去掉『只看三镜以内』看看全部」——空着还诱导人反复点最糟；没人交片时才说「你是第一个的话，后面的人就有参照了」。
- **链接要自己去下划线**：chip 从 `<span>` 换成 `<a>` 会带下划线、也会进键盘 Tab 序列，`proto.css` 补 `a.fchip{text-decoration:none;cursor:pointer}` 与 `:focus-visible` 描边，否则一排筛选看起来像一堆正文链接。
- **顺手修掉一个静默吞错**：写排序时把已经带 `desc` 的 `newer` 又套了一层 `desc()`，SQL 变成 `coalesce(...) desc desc`，`getWall` 的 `catch { return [] }` 把语法错误吞掉——页面不报错、墙上 0 条。现在 `catch` 里补了 `console.error`，这类「查询炸了但页面只是空一片」的问题下次能在服务端日志里看见。
- **验收**：新增 `scripts/check-topic-filter.mjs`（**10 项**），现造四条形状不同的作品（3 评 3 镜 / 1 评 5 镜 / 0 评没填分镜 / 0 评 2 镜且在推荐位），断言：① 四个 chip 都是带 `sort=` / `short=1` 的链接且默认只选「最新提交」；② 默认按发布时间倒序；③ 最多互评按评论数、同分退发布时间；④ 推荐位的那条第一；⑤ 三镜以内只剩 3 镜与 2 镜两条（5 镜与没填的被排除）；⑥ 叠加时 chip 的 href 仍带着另一维；⑦ 后台把 0 评那条提到第 1 后，换「最多互评」它仍在第一且卡片挂「运营第 N 位」；⑧⑨ 桌面 1280 一行四个、叠加时两个同时高亮、无下划线、不横向溢出；⑩ 手机 390 宽 chip 收在屏内。截图 `design\v76-topic-filter-desk.png` / `-mobile.png`（对着「最多互评 + 三镜以内」两维叠加的状态拍）。
- 踩坑：`psql -c` 传带中文的 SQL 在 GBK 控制台下报 `invalid byte sequence for encoding "UTF8"`，脚本里的 `sql()` 改成写 UTF-8 临时文件走 `psql -f` + `PGCLIENTENCODING=UTF8`；断言里「当前哪个 chip 选中」不能只看「第一个 `data-on`」，叠加时会有两个同时亮，要按 key 找。
- 回归：`check-topic-filter.mjs` **10/10**、`check-topic-funnel.mjs` **50/50**、`check-dashboard.mjs` **16/16**，`pnpm --filter @repo/web exec tsc --noEmit` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 排序状态只在 URL 里，切到别的专题会回到「最新提交」（没有跨页记住偏好）；② 「最多互评」用的是 `comment_count` 这个冗余计数，跟 v74 的按人去重不同口径（一个数评论条数、一个数人数），页面上两处都标了前缀，暂不统一；③ 没有「只看有封面的」这类更多维度，也没做分页（24 条封顶）。

### 三·四十九、同题墙翻页 + 记住排序（v77）

v76 让那排 chip 真的能筛，但也暴露出两个「明明有内容却看不到」的坑：**墙是 24 条一刀切**，一期待到第 25 条时后面的人永远看不到；**排序每次回落到「最新提交」**，常看「最多互评」的人从专题目录点进来就得重选一遍。v77 把这两件事一起补上。

- **翻页进 URL**：`?page=N`，一页 24 条，`limit 25 + offset` 多取一条只为判断「后面还有没有」，不显示出来。第 1 页不写 `page`（URL 干净，也是默认态）；页码上限 999 挡掉乱填的巨大值。
- **墙底翻页条**：`上一页 / 第 N 页（最后一页）/ 看更早的 24 条 / 回到最新`，只在该出现的时侯出现（第 1 页没有「上一页」，末页没有「看更早的」）。
- **`hrefWith` 变三维**：`t` / `sort` / `short` 之外多一个 `page`，翻页时排序与筛选都保住；换排序时页码也保住（不然翻到第 3 页换个排序又弹回第 1 页）。
- **页码越界给人话不给白屏**：`?page=9` 超出总页数时显示「第 9 页没有作品了——这一期没有你想的那么多条」+「回到第 1 页」按钮，而不是空一片让人以为挂了。
- **推荐位条数改成整期统计**：原来是「数这一页里有几条在推荐位」，一翻页就从 3 变 1。现在单独一条 `count(*) where boost_until > now()`，说的是这一期有多少，与页码无关。
- **记住排序**：新增 `components/sort-memory.tsx`（client）。规则很克制——**地址栏写了 `sort` 就听地址栏**（访客的明确意图最大），没写才读 `localStorage["jq.topic.sort"]` 补上；用 `router.replace(..., { scroll: false })` 不整页重载。隐私模式下 `localStorage` 抛错就静默放弃，不能让「记不住偏好」演变成「页面报错」。
- **验收**：新增 `scripts/check-topic-page.mjs`（**11 项**），现造 30 条同题作品（发布时间按分钟拉开，顺序确定），断言：① 30 条都挂上了这一期；② 第 1 页正好 24 条、不写页码、有「看更早的」且指向 `page=2`；③ 第 1 页就是最新 24 条；④ 第 2 页 6 条、写「第 2 页」、有上一页与回到最新、没有下一页；⑤ 两页无重复；⑥ `sort=comments&page=2` 仍是评论序后半段（99 评那条仍在第 1 页第一）；⑦ `page=9` 返回 200 + 人话 + 回第 1 页；⑧ 看过「最多互评」后从目录进（无 sort）自动补成 comments，chip 也对；⑨ 地址栏写 `sort=boost` 时不被记忆覆盖；⑩ 桌面翻页条一行、6 张卡片、不横向溢出；⑪ 手机 390 宽每个按钮都在屏内。截图 `design\v77-topic-page-desk.png` / `-mobile.png`（拍第 2 页末页态）。
- 踩坑：空页时整条 `data-pager` 不渲染，「回到第 1 页」在空态卡片里——断言取链接要「先在 pager 里找、找不到再从全文找」，否则这条永远假红；判断翻页条是否一行不能比 `getBoundingClientRect().top`（按钮有内边距、与文字基线不同高），要比**垂直中心**落在同一个 8px 桶里。
- 回归：`check-topic-page.mjs` **11/11**、`check-topic-filter.mjs` **10/10**、`check-topic-funnel.mjs` **50/50**，`pnpm --filter @repo/web exec tsc --noEmit` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 用的是「上一页/下一页」不是「加载更多」（刷片流那套无限滚动不适用在这里，墙要能被分享到具体一页）；② 没有「跳到第 N 页」输入框，页数多起来要连点；③ 排序记忆只管 `sort`，`short`（三镜以内）不记——那个是「临时看一眼」的视角，记下来容易让人以为自己的作品不见了；④ 分页按 offset 走，翻页期间有人交新片会让某条在相邻两页各出现一次（量小到不值得上 keyset 分页）。

### 三·五十、观看历史（v78）

v77 之后回头补了一个「用户自己的东西」：**看过什么能翻回去**。原先的设想是「推荐流缺加载更多」，查下来不成立——`/feed` 的 `SwipeFeed` 滑到倒数第二条就自动续页了；真正缺的是历史：库里只有 `events` 这种漏斗埋点（匿名也记、只为准算转化率），谁看过哪条、什么时候看的，没有任何地方能查。

- **记什么**：只在作品详情页 `/watch/[id]` 记一次「看过」。刷片流里一滑而过不记 —— 那里一处滑动就过一条，记下来整页历史都是误触，历史会立刻变成垃圾。作品页是明确的「我要看这条」，才是用户真会回头找的东西。
- **怎么记**：新表 `video_watches`（`user_id` + `video_id` 双列主键，两个 cascade 外键，索引 `(user_id, watched_at desc)`）。同一人同一条只留一行，再看一次 `watch_count + 1` 并把 `watched_at` 顶到最新 —— 历史要的是「最近看过的顺序」，不是「看过几次」的流水账，流水账交给 `events`。
- **不记匿名**：`POST /api/watches` 未登录直接 401。匿名的「看过」存下来只会变成隐私负担。
- **只记看得到的**：接口落库前先查一眼作品，`status !== published` 或 `visibility !== public` 一律回 `{skipped:true}`。记下来用户回头点开是 404，等于给他留了个坏链接。
- **页面侧去重**（`components/watch-track.tsx`）：`sessionStorage["jq.watched:<id>"]` 记一次，同一标签页里重复进出同一条只上报一次，兜住 React StrictMode 双执行 / 前进后退重挂载把「看了一次」记成两三次。换标签页再看仍 +1 —— 那确实是又看了一遍。隐私模式 `sessionStorage` 抛错就让它记，宁可多一条也别报错。
- **`/me/watches` 列表**：按 `watched_at desc` 取最近 60 条，复用 `reports.css` 那套 `rplist/rprow/rpthumb` 版式（左 16:9 缩略图 + 右信息块）。汇总条三个数：几条片子 / 几条看过不止一次 / 几条现在打不开。
- **历史里的死链不删只标**：作品转私密或下架后仍在历史里，但缩略图上盖「转私密了」/「已下架」，标题变灰、不给链接，行底「再看一遍」换成不可点的「已不可看」。删掉会让人以为「我明明看过，怎么没了」。
- **移出 / 清空都走两步**（`components/watch-remove.tsx`）：第一次点只把文案改成「再点一次移出」并 4 秒后复原，第二次才发 `DELETE`。和后台处置、举报一个手感，手滑点一下不会真删。
- **入口**：`/me` 的 `me-hint` 段落并列加一条「我看过的片 ↗」（与「我赞过与收藏的」「我举报过的」同一排）。
- **验收**：新增 `scripts/check-watches.mjs`（**21 项**），断言：① 迁移已落（表在、drizzle 记到第 25 条）；②③ 匿名 POST/GET 都 401；④⑤ 记一次落库、反复看只留一行且次数累加到 3；⑥ 转私密的片子不进历史；⑦⑧ 列表按最近看的倒序、次数与可看状态都在；⑨ 旁人拿不到我的历史；⑩ 登录用户在作品页打开一次 +1；⑪ 同标签页重复进出不再累加；⑫ 倒序 + 「看过 3 次」徽章；⑬ 汇总条三个数与列表对得上；⑭ 转私密后留在历史里但标「打不开」并关掉「再看一遍」；⑮⑯ 移出两步（第一次只上膛、库里一条没少；第二次真删）；⑰⑱ 清空两步 + 空态；⑲ `/me` 有入口；⑳㉑ 桌面 1280 / 手机 390 都不横向溢出。截图 `design\v78-watches-desk.png` / `-mobile.png`。
- 踩坑：① 作品页的 `playable` 是 `status==='published' && outputAssetId`，图文作品没有视频资产 → `playable=false`，一开始把 `WatchTrack` 挂在 `playable` 下，结果**图文作品看过一律不记**（验收里表现为「写了组件但计数不动」）；改成按 `status === 'published'` 收。② CDP 塞登录态用 `Network.setCookie({ url: BASE })`，用 `{ domain: "127.0.0.1" }` 在这个 Edge 版本上返回 `result: undefined`（虽然碰巧也生效了，但不可靠——上一版脚本正是靠它蒙过去的，直到换成 `url` 才稳定）。③ 断言汇总条不能写死数字（「1 条反复看」会随前面步骤变），要按列表实际值算期望。
- 回归：`check-watches.mjs` **21/21**，`pnpm --filter @repo/web exec tsc --noEmit` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 不做「清空单条之外的按时间批量删」（如「删掉 30 天前的」）；② 历史不分页，只看最近 60 条；③ 刷片流里划过仍不记（保留当前口径），也没做「不感兴趣」的负反馈（`video_watches` 建好之后这条路才铺平，下一步可做）；④ 没有「从历史里推算我喜欢什么」的推荐回流。

### 三·五十一、「不感兴趣」（v79）

v78 建好了「看过什么」，反过来还缺一个「再也不想看到什么」。刷片流原来只有点赞 / 评论 / 分享 / 详情，遇到不想看的只能滑走 —— 滑走什么都不改变，下一批还是它。

- **记什么**：新表 `video_mutes`（`user_id` + `video_id` 双列主键，两个 cascade 外键，索引 `(user_id, created_at desc)`）。划掉一条落一行，**幂等**：重复点仍回 `ok`，但带 `already:true`，库里还是一条 —— 用户点第二次只想确认「它真的不会再来了」。
- **不改作品、不写审计**：划掉只是「不推给我」，作品仍是 `published/public`，别人照常刷得到；这是观感，不是处罚，所以不进 `audit_logs`，也不动任何计数。想屏蔽一个人是另一件事（v58 的拉黑），两者别混。
- **生效范围**：`lib/feed.ts`（刷片流）与 `lib/discover.ts`（推荐流的作品 + 「值得认识的作者」分子）都用 `not exists (select 1 from video_mutes m where m.user_id = … and m.video_id = videos.id)` 剔掉。用 `not exists` 而不是拉一列 id 进来 `not in (…)`，屏蔽上百条也不会把 SQL 撑成几百个参数。「关注」tab 不受影响 —— 那是你自己选的作者。
- **当场抽走**：`components/swipe-feed.tsx` 的 `mute()` 先 `setItems(filter)` 把这一条从流里摘掉（进度条分母立刻少一，不重拉整页），再发 `POST /api/mutes`；失败就明说一句「没记下来」，不放回原位 —— 假装成功比说清楚更糟。按钮排在右侧按钮列最后一个（点赞 / 评论 / 分享 / 详情 / 不感兴趣），并比别的按钮淡一档：它是个「让它走开」的动作，不该跟点赞抢视觉。
- **`/me/mutes`**：`划于 X 前`、带「恢复」，顶上「全部恢复」，都走两步（第一次只把文案改成「再点一次恢复」，4 秒复原）。列表末尾写明「划掉的片子仍在它自己的详情页能打开」——避免被理解成「删了」。
- **入口**：`/me` 的 `me-hint` 段落里与「我看过的片」并列加「我划过不感兴趣的 ↗」。
- **埋点**：新增 `feed_mute`（`lib/track.ts` 的 `TrackName` + `apps/web/app/api/events/route.ts` 的 `NAMES` 白名单两处都要加，否则前端打点会被 400 丢掉）。
- **验收**：新增 `scripts/check-mutes.mjs`（**23 项**），断言：① 迁移已落；②③ 匿名 POST/GET 401；④⑤ 落一行 + 重复点幂等；⑥ 划不存在的作品 404 且不写脏行；⑦ 作品本身不动；⑧ 刷片流剔这一条、同作者另外两条还在；⑨ 别人不受影响；⑩ 推荐流也不出现；⑪ GET 只列自己的；⑫ 恢复一条立刻回流；⑬ 全部恢复；⑭⑮ 刷片流第 1 屏有「不感兴趣」且整枚在屏内；⑯⑰ 点下去当场抽走（DOM 里没了、进度分母少一）并落库；⑱⑲⑳ `/me/mutes` 两步恢复 + 空态；㉑ `/me` 有入口；㉒㉓ 桌面 1280 / 手机 390 都不横向溢出。截图 `design\v79-mute-feed-mobile.png`、`design\v79-mutes-desk.png` / `-mobile.png`。
- 踩坑：加了第 5 枚按钮后，右侧按钮列被底部 Tab 条盖住半截（390×900 实测标签压在「首页 / 专题 / …」那排上），给 `@media (max-width: 899px)` 单独把 `.feedrail` 的 `bottom` 从 28px 抬到 72px；验收里加了一条「整枚按钮在屏内」的断言，光看截图容易漏掉这种「能点但被盖住」的问题。
- 回归：`check-mutes.mjs` **23/23**，`pnpm --filter @repo/web exec tsc --noEmit` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 只按「条」划，不做「整个作者不感兴趣」（那归拉黑）；② 没做「划多了自动降低同类题材」的画像回流 —— 用户明确说过不要那一套；③ 划掉的记录不分页，只看最近 100 条；④ 恢复不改埋点，`feed_mute` 与「恢复」不成对，暂时算不出「划掉后又后悔」的比例。

### 三·五十二、M4 深度诊断（会员）（v80）

M4 清单上最后一块是「深度诊断」。先把现状查清楚再动手：免费浅诊断（`apps/worker/src/jobs/analyze.ts` 的 `buildDiagnosis`）**其实已经带了前后 diff 和下一步计划**，`/api/diagnosis` 里 `level==='deep'` 那条分支却是一句写死的 402 占位（「还在开发，先用免费基础版」）。所以这一步真正缺的是三件：**逐镜判定 → 与上一次逐镜对齐 → 可导出的报告**。

- **不假装看得见画面里的人**：本仓库没有视觉模型。深度版只判「**时长 × 画面变化量 × 明暗**」三项配不配，不判景别、不判机位、不判越轴，并把这条写进结果里（`scope.measured` / `scope.notMeasured`），卡片与报告页都原样印出来。这与仓库既有立场一致（越轴误报率高就宁可不判），也比「AI 说你构图不行」诚实。
- **不加迁移**：`diagnoses.depth` 本来就是 text，深诊断写一行 `depth='deep'`、`status='done'`，结果整份塞进 `score` jsonb，`summary` 存一句话结论，`costTokens=0`（纯规则，没调模型）。**每次深诊断留一行不删** —— 额度按「本月建了几行」算，删旧行等于白送额度；免费浅诊断那句「只删 `depth='shallow'` 的旧行」不受影响。
- **复用已有度量，不重跑 ffmpeg**：`video_metrics` 的 schema 注释本来就写着「深度诊断复用同一份 metrics」，所以深诊断是**纯函数 + 同步返回**：不碰 ffmpeg、不进 worker、不轮询。取最近两条 metrics，最新=这一版、上一条=上一次，用来做逐镜对齐。
- **逐镜判定怎么给**（`apps/web/lib/deep-diagnosis.ts` 的 `judgeShot`）：按优先级取**第一条**命中的，每条只给**一条**改法 —— 不到 0.5s 读不完 / 长且静 / 猛且长 / 偏暗 / 过曝 / 发灰 / 与前一镜亮度差 ≥30（会被读成换场）/ 与前镜同档同长 / 末镜 < 0.8s / 正常。档位阈值与 worker 的 `shotFlags` 同一套（<0.015 静、<0.06 轻、<0.15 明显、否则过猛），免得免费版说「平」、深度版说「动」，两张卡打架。
- **与上一次逐镜对齐**（`buildPairDeltas`）：按位置对齐到 `min(上次镜数, 这次镜数)` —— 镜数都变了，位置就没有意义，多出来的不进对比。每镜一句话：「短了 1.8s / 亮了 12 / 变化从安静变成明显运动」，一样就写「跟上次一样」；汇总是一句「4 镜能按位置对上，其中 1 镜有变化：1 镜变短」。
- **200 字计划**（`buildPlan200`）：六段拼（结构 → 最该动的镜 → 第二件事 → 与上次比 → 练习 → 收尾），超过 260 字按「先砍对比 → 再砍第二件事 → 再砍练习」删，不足 180 字用三条通用句补齐。实测落在 187–202 字。它是一段能照着改的话，不是三条 bullet 换个说法。
- **接口**（`apps/web/app/api/diagnosis/route.ts` 的 deep 分支）：`limitOf(user,"diagnosis:deep")` 拿额度（免费 0 / 会员 30）；`limit<=0` 回 **402 `need_member`**；本月用满回 **402 `quota_exhausted`**；两种都带 `quota` 与 `exits`（「先用免费基础版」/「开通会员」/「下月 1 日恢复」），不是一个干瘪的错误码。没有 metrics 回 **400 `no_metrics`**（「成片刚渲染完会自跑一次，等几秒」）。成功直接 200 `{jobId,status:'done',level:'deep',quota}`，前端不轮询。
- **报告页** `/watch/[id]/report`：五节（一句话结论 → 逐镜诊断表 → 跟上一次逐镜对一遍 → 下一支只改这两件事 → 测了什么 / 没测什么），页脚带报告 id、作品 id、指标时间。**不做服务端 PDF** —— 中文 PDF 要嵌字体子集，仓库没有这个依赖；改成打印友好页 + `window.print()`，用户「另存为 PDF」即可，按钮文案直接写「导出诊断报告（可打印 / 存为 PDF）」。`@media print` 把左栏 / 顶栏 / 右栏 / 底部 Tab / 工具条 / 页脚全部 `display:none`，强制白底黑字，`@page margin:16mm 14mm`。
- **入口**：作品页在免费卡下面渲染深度卡（逐镜行 `data-deep-shot` + 对比 `data-deep-pair` + 计划 `data-deep-plan` + 报告入口 `data-deep-report`），再下面是「跑一次深度诊断」按钮。免费卡页脚那句「景别与机位留给深度版」同步改口径（免费和深度都不做），免得前后矛盾。
- **验收**：新增 `scripts/check-deep.mjs`（**30 项**），断言：① 出片自带 metrics + 免费版（深诊断的前提）；②③④ 匿名 401 / 旁人 403 / 不存在 404；⑤⑥ 免费用户 402 `need_member` 且给出口；⑦⑧ 会员跑得动、`depth=deep` 与浅诊断分开存；⑨ 结果外壳；⑩⑪⑫ 逐镜条数与成片对得上、每镜指得出证据、建议改的那几镜改法互不重复；⑬ 第一次没有上一版；⑭⑮ 计划 180–260 字且点名镜号；⑯ 明写景别与越轴不做；⑰⑱ 造一份「上一版」指标后额度 1→2、每次留一行；⑲⑳ 逐镜对齐（第 1 镜报「短了 1.8s」）与一句话汇总；㉒–㉖ 作品页卡与报告页（行数、计划、报告入口、打印按钮、两视口不横向溢出）；㉗ 切到 print 媒体后左栏 / 顶栏 / Tab / 工具条 / 页脚确实 `display:none`、底色转白；㉘ 手机作品页按钮整枚在屏内；㉙ 手机报告页逐镜改成「一镜一卡」（表头收掉、判定与改法都在屏内）；㉚ 没跑过深诊断的片子报告页给空态而不是白屏；㉛ 用满 30 次后第 31 次 402。截图 `design\v80-deep-desk.png`、`design\v80-report-desk.png`、`design\v80-report-mobile.png`。
- 踩坑：① **Edge 158 的 headless 起不来了** —— `DevTools listening on ws://…` 打印出来之后进程 access violation（`0xC0000005`）直接死，端口连不上，验收里全变成 `fetch failed`。改用 Playwright 自带的 Chromium（`C:\Users\Administrator\AppData\Local\ms-playwright\chromium-1148\chrome-win\chrome.exe`，131.0.6778.33）跑同一套 CDP，一次就通；脚本里写成「有 Chromium 用 Chromium，没有退回 Edge」。② 页面验收**先 500**，日志里是 `Cannot read properties of undefined (reading 'used')`：额度占位行 `score='{}'` 插在了页面验收之前，作品页读到空壳行就炸。两头都改 —— 占位行改成复制真实那份 `score`，页面侧对 `quota` 做兜底（`result.quota ?? {used:0,limit:30}`），jsonb 本来就可能缺字段，不能让一行脏数据把整页打成 500。③ `psql -f` 默认 **不因 SQL 报错而返回非 0**（`-c` 会），脚本里的 `sql()` 一开始被骗过去了：`order by computed_at`（列真名是 `created_at`）静默失败，导致「上一版」指标压根没插进去、逐镜对比断言一直空。加上 `-v ON_ERROR_STOP=1` 才现形。④ 手机报告页的逐镜表一开始给了 `min-width:760px` 让它横滚，实测**最该看的「改法」列被推到屏幕外**，等于没有；改成 899px 以下「一镜一卡」（表头 `display:none`、`tr/td` 转 block、字段名靠 `td[data-label]::before` 顶出来），判定与改法就都在屏内了。
- 回归：`check-deep.mjs` **30/30**，`pnpm --filter @repo/web exec tsc --noEmit` 干净，构建已重建并重启（`/api/health` 200 `db:up`）。
- 留白：① 不接视觉模型，景别 / 机位 / 越轴仍然不判（这是产品立场，不是没做完）；② 报告不做真 PDF 文件，只有打印页；③ ~~深诊断历史行都留着，但页面只渲染最新一份~~ → v81 补上（见三·五十三）；④ 逐镜判定只按位置对齐，镜序一变（插入或删一镜）后面全部错位，当前不试图做智能匹配。

### 三·五十三、深度诊断记录页 + 报告版本切换（v81）

v80 把「深度诊断」跑通了，但它只解决「现在这一版该怎么改」。用户改完素材重渲、再跑一次，作品页看到的永远是最新那份，**第一版说了什么、改完到底动没动，看不着了** —— 而 `diagnoses` 里每一行都还在（v80 的额度就是按行数算的）。这一轮把那些躺着的行摆出来。

- **不加表、不加字段**：版本号是算出来的 —— 同一个 `video_id` 的深诊行按时间去数第几行。排序口径与报告页一致（`created_at desc`），所以「记录页看到的第 N 版」和「报告页翻到的第 N 版」一定是同一份，不会各说各话。
- **记录页 `/me/diagnoses`**（`apps/web/lib/diagnosis-history.ts` + `app/me/diagnoses/page.tsx`）：一条片一组、组内新版在前；组头是封面、标题、「改过 N 版」；每一版一块，写「第 N 版 / 共 M 版」+ 时间 + 镜数 + 建议改几镜 + 计划字数 + 一句话结论 + 「vs 上一版：…」（第一版没有这行）。顶上一排可数的名字：**几份报告 / 几条片 / 几条改过不止一版 / 本月已用几次**。列表取最近 60 份，但**本月用量单独数一遍**（跨月时列表长度不等于额度），不拿列表长度当额度。
- **报告页支持 `?d=<诊断id>`**：默认仍是最新一版；作者可以翻到任意一版，页头写「第 N 版（共 M 版）」，上方多一条版本条（`data-report-ver`）——「← 看更早的第 N-1 版」「更新一版（第 N+1 版）→」「回最新一版」，末了写一句「换版只是换看哪一份结论，不改作品、不消耗额度」。**只有作者看得到**：别人打开你已发布的作品，报告页只给最新那份、也没有版本条（别人的练手版本不该外露）；拿别的片的诊断 id 拼 `?d=` 一律不认，回落到最新一版。**打印时版本条收掉** —— 打进纸里的只有报告本身。
- **入口**：「我的」页提示行加了「我的深度诊断记录 ↗」，深诊卡页脚加了「我跑过的每一版 →」。
- **样式**（`app/diagnosis.css` 的 `.dh*` + `.rptver`）：899px 以下版本条的提示语换行、`看这一版报告` 按钮拉满一行，切换按钮不会被挤出屏。
- **验收**：新增 `scripts/check-deep-history.mjs`（**25 项**）—— ① 两条片子各自出片 + 免费版；② 没登录打不开记录页（307 → /login）；③④ 新人看到空态、非会员被告知这是会员权益（不是被挡在门外）；⑤⑥ 会员两条片各跑一次、A 再跑第二版并留两行、额度走到 3/30；⑦–⑫ 记录页分两组、组上写版数、每一版都有身份与直链、组内新版在前、**统计数字与人话对得上**（3 份报告 / 2 条片 / 1 条改过不止一版 / 本月已用 3-30，断言前先把 Next 插进 HTML 的 `<!-- -->` 去掉，否则「`<b>3</b>/30`」永远匹配不上）；⑬ 换个人看不到我的；⑭–⑰ 默认最新一版 + 版本条、`?d=` 真的翻到第一版（页头文案、逐镜条数、**那一版自己的计划**都跟着换）、第一版没有「看更早」；⑱ 跨片伪造 `?d=` 不认；⑲ 旁人只拿最新一版、无版本条；⑳ 只跑过一版的片子不摆切换器；㉑–㉕ 桌面 1280 与手机 390 两视口不横向溢出、按钮与版本条都在屏内、print 媒体下版本条 `display:none`。截图 `design\v81-diagnoses-desk.png`、`design\v81-diagnoses-mobile.png`、`design\v81-report-ver-desk.png`、`design\v81-report-ver-mobile.png`。
- 踩坑：① 断言统计数字时一直 FAIL —— 不是页面错，是 **React 在文本与表达式之间插了 `<!-- -->`**（`<b>3</b>/<!-- -->30`），`includes(">3</b>/30")` 永远为假；给 `page()` 加一句 `replaceAll("<!-- -->","")` 就好。② 报告页「三、跟上一次」把 `pairSummary` 与下面那句空态说明一起印了，第一版读起来是同一句话说了两遍 —— 没得比时就不印 summary。
- 回归：`check-deep-history.mjs` **25/25**、`check-deep.mjs` 30/30 不受影响，`tsc --noEmit` 干净，构建已重建并重启。
- 留白：① 不做「两版并排对比」（逐镜对齐已经在报告页，再并排是重复造表，价值不高）；② 不做分页（只列最近 60 份）；③ 报告页仍不能删除旧版本 —— 深诊行是额度凭据，删了额度就对不上账。

### 三·五十四、会员订单链路（v82）

- **为什么做**：到 v81，会员权益（4 套皮肤 + 深度诊断 30 次/月）已经有真东西，但「怎么变成会员」只有一条路 —— 进数据库改一行 `users.tier`。`/pro` 上还挂着一句「支付未接通」。这不是缺一个支付网关的问题，是缺一整套「下单 → 对账 → 开通 → 到期」的记录：谁买的、买了多久、到期哪天，事后都得答得上来。
- **数据**：新表 `orders`（迁移 `0026_membership_orders.sql`，journal idx 26）。字段 `order_no`（QJ+日期+6 位随机，唯一）、`user_id`（cascade）、`plan`（monthly / yearly）、`amount_fen`（**金额一律存整数分**，库里不放浮点）、`status`、`channel`（现在只有 manual）、`note`、`submitted_at` / `paid_at` / `period_start` / `period_end`、`reviewer_id`、`expires_at`。`status` 用 text 不建 enum：状态词以后还会加（refunded 之类），枚举迁移比加一行贵。
- **状态机**（`apps/web/lib/orders.ts`，唯一入口）：`pending` →（用户点「我已完成支付」）→ `submitted` →（管理员确认）→ `paid`；`submitted` 可被驳回成 `rejected`；`pending` 可被用户 `cancelled`；超过 30 分钟未付读出来就是 `expired`。**过期是算出来的**（`showStatusOf()`），不养定时任务 —— 展示状态不该依赖 worker 是否在跑。
- **到账口径（最要紧的一条）**：`confirmOrder()` 是整个仓库**唯一**会把 `users.tier` 抬成 `pro` 的地方。续期从「现在」和「现有 `tier_expires_at`」里取更晚的那个往后接 30 / 365 天，所以提前续费不会把剩下的天数吞掉（最容易记仇的一处）。到期回落靠 `entitlements.effectiveTier`（读的时候算，`tierExpiresAt` 早于现在就是 free），因此也不需要定时任务。每次确认 / 驳回都写一行 `audit_logs`（`order_paid` / `order_rejected`），能回答「这个人的会员是谁给的、哪一单」。
- **幂等**：同一档还有 `pending` / `submitted` 的单，`POST /api/orders` 直接把那张还回来（`reused: true`），不重复造单 —— 不然用户连点两下就多出两张单，对账时分不清哪张是真的。
- **接口**：`POST /api/orders`（下单，`plan` 白名单）、`GET /api/orders`（我的单）、`PATCH /api/orders`（`submit` / `cancel`）；`GET /api/admin/orders`（待确认队列 + 最近处理 + 本月成交/收入，**仅 admin**，moderator 不行）、`PATCH /api/admin/orders`（`confirm` / `reject`）。非 admin 打接口是 403、打页面是 404 —— 权限问题与「页面不存在」分开。
- **页面**：`/pro` 加「买会员」区（当前状态 + 两档卡 + 下单按钮；下单后原地亮出单号、`我已完成支付`、`去我的订单`）；`/me/orders` 我的订单（摘要条 + 每单一卡：金额、单号、状态徽标、生效区间、待支付的两个动作）；`/admin/orders` 审核台（待确认队列带下单人昵称与邮箱，两个按钮都点两下才生效 —— 点错一次就是白送一年会员）。「我的」页与 `/admin` 都加了入口。
- **样式**：新增 `app/orders.css`（`.mp*` / `.od*` / `.orv*`），三处共用一个状态色系（wait / ok / bad / off），左侧 3px 色带就是状态，扫一眼不用读字；899px 以下两档卡改单列、按钮拉满、`od-meta` 竖排。基础规则都在媒体查询之前。
- **验收**：新增 `scripts/check-orders.mjs`（**30 项**，不造视频，30 秒量级）—— ① 没登录下单 401；② 假套餐 400 且库里没多单；③④ 月付 ¥29（2900 分）、单号格式、初始待支付、有效期 25–35 分钟；⑤ 同档再点复用同一张（`reused`）、库里仍 1 张；⑥ 另一档是新单、两张并存；⑦ 只看得到自己的单；⑧ 别人替我提交凭证 403；⑨ 提交凭证变 `submitted` 但**不抬会员**；⑩ 把 `expires_at` 拨到过去 → 列表显示「超时未付」、再提交被拒（无定时任务也算得出）；⑪⑫ 过期后能重新下单、取消后不能再提交；⑬ 用户自己确认到账 403；⑭ 管理员队列里能看到并计数；⑮ 确认到账 → `paid` + `tier=pro` + 到期≈30 天；⑯ `audit_logs` 有 `order_paid`；⑰ 提前续年付从原到期时间（+10 天）往后接 365 天（≈375 天）；⑱ 已生效的单不能再提交；⑲ 驳回 → `rejected`、tier 不动、写 `order_rejected`；⑳㉑ `/pro` 有下单区且会员状态对、游客有「先登录」提示；㉒㉓ `/me/orders` 两张单齐全、别人是空态；㉔ 到期后页面回落成免费版；㉕㉖ `/admin/orders` 有队列与两个按钮、普通用户 404；㉗–㉚ 桌面 1280 与手机 390 三页不横向溢出、按钮在屏内。截图 `design\v82-pro-desk.png`、`design\v82-orders-desk.png`、`design\v82-admin-orders-desk.png`、`design\v82-orders-mobile.png`。
- 踩坑：① 第一版迁移 `CREATE TABLE orders` 里的 `id` **漏了 `DEFAULT gen_random_uuid()`** —— drizzle 侧写着 `.default(sql\`gen_random_uuid()\`)`，但 DB 没默认值，插入直接 NOT NULL 违规，全部下单接口 500。因为 0026 还没提交，改文件补上默认值，再 `ALTER TABLE orders ALTER COLUMN id SET DEFAULT gen_random_uuid();` 并把 `drizzle.__drizzle_migrations` 里那一行的 `hash` 更新成新文件内容的 sha256（否则下次 migrate 会以为这版没跑过、重跑 CREATE TABLE 报错）。
- 回归：`check-orders.mjs` **30/30**，`check-deep-history.mjs` 25/25、`check-deep.mjs` 30/30 不受影响，`tsc --noEmit` 干净，构建已重建并重启。
- 留白：① 不接支付网关（内测阶段人工对账本来就是对的，接了支付宝要么走个体户资质、要么走第三方，都还不到时候）；② 不做「上传付款截图」（多一步上传 + 多一份存储，人工对账靠订单号备注够用）；③ 不做自动续费 / 退款 / 开票 —— 自动续费还要接代扣协议，退款得等真有收入再定规则；④ 订单列表不分页（只列最近 20 张，够用）。

### 三·五十五、成片 / 切片 / 封面搬进对象存储（v83）

- **为什么做**：v57 之后原片已经进桶，但**用户真正看的东西**（成片 mp4、HLS 三档切片、封面 jpg）还全在本机 `outputs/`、`covers/` 里。于是有两个后果：① 换机器 / 重新部署，全部作品一夜之间变成 404；② 成本看板的「存储构成」里桶只算原片，桶外那几百 MB 变成了看不见的账。这一版把三样东西按前缀搬上去：`outputs/<videoId>.mp4`、`outputs/<videoId>/hls/v{0,1,2}/*.ts|*.m3u8`、`covers/<videoId>.jpg`。
- **归档放在写库之前**（`apps/worker/src/jobs/archive.ts` + `jobs/render.ts`）：出片 → 拼封面 → 建 ABR → `pushFiles()` 进桶 → **再** `db.transaction` 写 `videos.status='published'`。这样「published ⇒ 桶里一定已经有」；归档失败只 `warn` 并 `archived=null`，片子照常发、行为退回 v82，不会因为对象存储抖动把作品卡在 draft。
- **清本地要等诊断读完成片**：出片后会自动跑一次浅诊断（`analyzeVideo` 要读本地 mp4 算镜长/黑场），所以清理放在诊断**之后**：`okKeys = keys ∪ skipped` 的文件 + `hls/` 整个目录一起删，日志打 `[archive] <id> 本地已清 …（释放 X MB）`。想留一份本地做兜底就设 `ARCHIVE_KEEP_LOCAL=1`（默认不留）；整个归档开关是 `TOS_OUTPUTS=0`。
- **读路径一行没改前端**：`/api/hls/[id]/[...seg]` 本地 `stat` 失败 → 若 `STORAGE_DRIVER=tos` 且桶里有这个 key → **302 到 30 分钟预签名**（`Cache-Control: private, max-age=60`），否则才 404。成片与封面沿用 `/api/media/[assetId]` 的 302 范式，Range 由 TOS 处理，`<video>` 拖进度条仍是 206。播放页、刷片流、卡片封面全都不需要知道文件在哪。
- **诊断侧改成 `materialize()`**：`jobs/diagnosis-job.ts` 与 `dev/analyze-backfill.ts` 原来直接 `resolveStoragePath(outputKey)` 读本机，现在先按需把成片拉回本地再 ffprobe —— 成片已经不在本机了，这一步是必须的。
- **存量搬迁脚本** `apps/worker/src/dev/push-to-tos.ts`：把 v83 之前的老片一次性推上去。`--dry` 只报计划、`--delete` 推完删本地、`--force` 覆盖、`--video <id>` / `--limit N` 收窄范围；默认 `skipExisting` 幂等（桶里已有就跳过），`--delete` 也只删「本次确认已上传或桶里本来就有」的文件，不会把没传成功的本地文件删掉。跑完打印「本地还占：outputs … / covers …」。
- **成本看板改口径**（`lib/ai-cost.ts` 的 `measureStorage()`）：`STORAGE_DRIVER=tos` 时逐项 `tosUsage()` 统计 `outputs/`、`uploads/`、`covers/` 三个前缀，标签后缀标「（TOS）」，本机剩余目录合成一条「本机其它（临时/导出）」。之前桶里只看到上传原片，现在成片与转码、作品封面都在同一张图上。
- **顺手修掉一个会被静默吞掉的坑**：`tosHead()` 判「对象不存在」原来只认 `code === "NoSuchKey"`，而 TOS SDK 实测只给 `statusCode 404` + 头 `x-tos-ec: 0017-00000003`（`code` 为空、`message` 空串）。`pushFiles()` 的「先 HEAD 再决定传不传」因此把 12 个文件全判成失败、一个都没传，日志里只有一句空消息的 `首个失败`。worker 与 web 两处 `tosHead` 都补上 `ec === "0017-00000003" || statusCode === 404`。这个坑之前 `check-tos.mjs` 用 `.catch(() => null)` 兜住了，所以一直没暴露。
- **播放器画幅的连带修复**：成片进桶之后，HLS 首帧到位前 `video` 的「固有比例」会退到 `poster`（封面恒 1280×720 的 16:9），竖屏片就被摊成 398×224 的横盒子。`HlsPlayer` 增 `ar` 参数、`watch/[id]` 两条播放分支都显式写 `style={{ aspectRatio }}`，竖屏恢复 398×708（手机 390 下 344×612）。
- **验收**：新增 `scripts/check-tos-output.mjs`（**27 项**，现造 3 段竖屏 + 2 段横屏素材）—— ①出片 ②`storage_key` ③④本地成片/封面已删 ⑤⑥桶里有且 `video/mp4` ⑦⑧`/api/media` 302 + Range 206 ⑨⑩封面 1280×720、匿名 302/200 ⑪⑫⑬⑭ HLS master 三档 v0/v1/v2、切片 302 且首字节 `0x47` ⑮⑯横屏片 1920×1080 同样三档 ⑰私密片匿名与别家 403、作者 302 ⑱播放页仍挂 `/api/hls` ⑲造存量场景 ⑳ dry-run ㉑实跑幂等（传 0 / 跳过 1）㉒`--delete` 只删已确认 ㉓成本看板三个（TOS）标签 ㉔㉕㉖桌面竖屏 398×708 / 横屏 646×363 / 手机 344×612 ㉗存储构成合计 193.2MB。截图 `design\v83-watch-tos-desk.png`、`design\v83-watch-wide-desk.png`、`design\v83-watch-tos-mobile.png`、`design\v83-cost-storage-desk.png`。
- 踩坑：① 验收脚本里 `spawnSync(pnpm.cmd, …)` 在 Node 22 直接 `EINVAL`（拿到 `status=null`、输出为空），`.cmd` 必须走 `cmd.exe /c`；② 子进程不会自己读 `.env`，tsx 脚本进去就判「TOS 没开」直接退出，脚本里补了 `ENV` 注入；③ Playwright 自带 Chromium 不含 H.264/AAC，HLS 一律报 `manifestIncompatibleCodecsError`，验收改用本机 Chrome（`%LOCALAPPDATA%\Google\Chrome`）才测得出真实播放状态；④ `.next/cache/.tsbuildinfo` 攒坏会让 `next build` 崩在 `Debug Failure. Expected D:/… === D:\\…`，删掉 `apps/web/.next/cache` 即可；⑤ 两次构建并发跑同一个 `.next` 会互相踩，`Collecting build traces` 直接卡死，重建前先确认没有残留 `next build` 进程。
- 回归：`check-tos-output.mjs` **27/27**，`check-tos.mjs` 32/32、`check-orders.mjs` 30/30 不受影响，web/worker 双端 `tsc --noEmit` 干净。
- 留白：① 历史本地文件没有全量搬（只保证新片进桶，老片按需 `push-to-tos.ts`，避免一次性几百 MB 流量）；② 桶上没有生命周期规则（原片 90 天转低频、临时文件 24h 删仍按需求文档留着）；③ 不做 CDN / 自定义域名，仍走桶直连 + 预签名 302。

### 三·五十六、存储对账 + 清孤儿（v84）

- **为什么做**：v83 把成片/切片/封面搬进桶之后，桶和库变成两份账，谁对谁已经没人能一眼说清。实测跑一次就翻出三类问题：① 桶里躺着没人认领的对象（老 render 残留、上传中断、删片没删对象）；② 库里有 `storage_key`、桶里却没有的「缺件」（历史测试数据被手删、换封面留下的旧资产行）；③ 老片的 `outputs/<id>/hls/` 切片因为 `hls_manifest` 为空被误判成孤儿 —— 这类判错最要命，运维按清单删一次就把老片点成默认档 404。
- **一份判据，两处执行**：`apps/web/lib/storage-audit.ts`（后台卡片 + 接口）与 `apps/worker/src/dev/storage-gc.ts`（命令行清理）用**同一套**三档规则：`key ∈ video_assets.storage_key` 算有主；`outputs/<id>/hls/…` 且该 id 在 `videos` 里、或 `outputs/<id>.mp4` 在资产表里登记过，算切片；其余才是孤儿。页面显示的和脚本会删的是同一批 key，不会「页面说干净、脚本却动手」。
- **缺件分三种**：`recoverable`（本机还留着一份，能靠 `push-to-tos` 补）、`lost`（哪都没有，只能补备份或重出片）、`inUse`（有在架作品在用它 —— 这种是用户能直接看到的坏片，优先级最高）。列表按 `inUse → recoverable` 排序，第一眼看到的就是该动手的那几条。
- **看的地方**（`GET /api/admin/storage`，只有 admin，普通用户 403）：后台「审核与数据」页新增 `AdminStorage` 卡片（`app/storage-audit.css` 的 `.sa*`，全部走 `--s1/--ink/--ink3/--overlay` token），四个数 + 两段清单：桶内对象数与体积、`present/expected` 主件、HLS 切片数、孤儿数与体积；下面分别列缺件（带「在架缺件/可补推/已丢失」标记 + 片名可点去 `/watch`）和孤儿（前 20 条，按体积倒排）。
- **清理脚本** `packages/worker/src/dev/storage-gc.ts`：默认只对账（打印孤儿/缺件清单 + 「未加 --delete」），`--delete` 才真删；删除前对每个 key 再核一遍「在 SCOPE 前缀下、且不在资产表里」，绕不过判据的一律 `跳过（判据复查不通过）`，删完重新列一遍桶复核数量。
- **`push-to-tos.ts` 补漏段**（v84 新增）：v83 版本只遍历 `status='published'` 的作品，**草稿片、失败重渲染、换过封面的历史资产行永远碰不到** —— 实测库里 82 个主件有 30 个缺件就是这类。现在主循环跑完会再扫一遍「没被已发布作品引用」的资产行，本地还在就补推（连 `outputs/<id>/hls/` 一起），不在就跳过。本轮实跑：上传 211 个对象 177.1MB → 补漏补进 9 个 → 桶内 220 个对象 177.2MB，缺件从 82 降到 30（剩下 30 个本机也没有，属历史测试数据）。
- **`lib/tos.ts` 增 `tosListKeys(prefix, max)`**：TOS 的 `listObjects` 没有「返回 key 列表」的封装，`tosUsage` 只给合计。新函数按 1000 一批翻页（`IsTruncated` 才取 `NextMarker`，marker 不能传 `undefined`，否则签名与实参对不上报 `SignatureDoesNotMatch`），并在超过 `max` 时标 `truncated`，对账页会显示「本次扫描截断」，不装作全对。
- **验收**：新增 `scripts/check-storage-audit.mjs`（**26 项**，不造视频，约 1 分钟）—— ①匿名 401 ②普通用户 403 ③admin 200 且字段齐 ④`present+missing===expected` ⑤缺件三分账 ⑥`bucket.objects/bytes` 与独立 `listObjects` 复算一致 ⑦`expected` 等于库里资产行数 ⑧孤儿 ⑨已丢失缺件 ⑩可补推缺件 ⑪老片切片不算孤儿 ⑫gc 不加 `--delete` 只对账 ⑬dry 后对象还在 ⑭`push-to-tos` 补漏段生效 ⑮补完桶里有 ⑯补完不再报缺件 ⑰`--delete` 删并复核 ⑱删完 HEAD 404 ⑲只删桶里的、库里的账不动 ⑳–㉓卡片结论/四类数字/缺件标记/孤儿列表 ㉔桌面 1280 不横溢 ㉕手机 390 两列不横溢 ㉖普通用户 `/admin` 404 且看不到卡片。截图 `design\v84-audit-desk.png`、`design\v84-audit-card.png`、`design\v84-audit-mobile.png`。
- 踩坑：① 卡片第一版把颜色写死成 `#fff`/`#f7f7f7`，而这个站是深色主题，截图上 key 几乎看不见 —— 改成项目 token（`--s1/--ink/--ink3/--overlay`）后才正常；② `next start` 必须**先 `. .\scripts\env.ps1`** 再起，否则 `STORAGE_DRIVER` 没进来，对账会退到本地口径，页面上「桶内 493 个对象 382MB」其实是本机 `outputs/`+`covers/` 的文件数，而独立 `listObjects` 只有 220 个 —— 验收 ⑥ 就是靠这个口径对不上才发现的；③ 上一版构建残留的 `next build` 进程会一直握着 `.next\trace`（`Remove-Item` 报 `Access denied`、目录删不掉），必须先用 WMI `Invoke-CimMethod -MethodName Terminate` 把它们清掉，否则下一次 build 卡在 `Creating an optimized production build` 不动。
- 回归：`check-storage-audit.mjs` **26/26**，`tsc --noEmit` 双端干净，web 重构建并重启、worker 已重启。
- 留白：① 老片搬完仍保留本机副本（`--delete` 只清桶里的孤儿，不动 `outputs/` 那 381MB 本地原件，要不要清是另一个决定）；② 缺件不自动删资产行（先让「在架缺件」可见，再决定是补件还是让它下架）；③ 桶生命周期规则仍未配（需求文档 15.5 挂着）。

### 三·五十七、本机工作盘回收（v85）

- **为什么做**：v83 把成片/切片/封面搬进桶之后，桶是系统记录，本机 `outputs/`+`covers/` 那份就只剩「出片时的工作区」身份 —— 但没人敢删，于是本机一直压着 493 个文件 382.5MB。v84 的对账只回答了「桶 vs 库」，没回答「本机这一坨能不能清」，这版补上。
- **判据**：`apps/worker/src/dev/prune-local.ts` 把本机文件跟桶里的 key 对起来，分三档 —— ①**已在桶里（可清）**：删了不影响任何页面播放；②**桶里还没有（要留）**：本机是唯一一份，先 `push-to-tos.ts` 补推，`--delete` 也**不会**碰它；③**本地孤儿**：桶里没有、`videos`/`video_assets` 也都认不到（老 render、删片没删目录的残渣），默认同样不删，要删得同时加 `--orphan`。认主规则跟 `storage-gc.ts`、后台卡片逐条一致（老片 `hls_manifest` 为空，只要作品 id 有行或 `outputs/<id>.mp4` 登记过，切片就算有主）。
- **三道安全闸**（任何一条不满足就不删）：①`STORAGE_DRIVER` 不是 `tos`、或 `TOS_*` 不全 → 直接退 0 不干活（本地模式下「桶」就是本机盘，删了就是删库）；②`ARCHIVE_KEEP_LOCAL=1` → 退非 0（用户明确要留本地副本）；③每个待删文件在删前复查「绝对路径在 `STORAGE_ROOT` 之内、key 落在 `outputs/`|`covers/` 前缀、且桶里确实有」，绕不过的一律 `跳过（复查不通过）`。
- **参数**：默认只对账（打印三档清单 + 「未加 --delete」）；`--delete` 删「已在桶里」那批；`--orphan` 连本地孤儿一起；`--scratch` 连下划线开头的验收临时目录（`_e2e`、`_deep`…）一起；`--limit N` 试水。删完自动后序删空目录（`outputs/<id>/hls` 删完只剩空壳），并打印复核行「本地还占 X 个文件 … ；桶内 N 个对象（删前 M 个，应当不变）」。
- **页面上看得见**：`GET /api/admin/storage` 增 `localDisk`（`files` / `bytes` / `reclaimFiles` / `reclaimBytes`），后台「存储对账」卡片多一行「**本机工作盘**：outputs/ 与 covers/ 还压着 N 个文件 X MB，其中 K 个 Y MB 已在桶里 `可回收` … `tsx src/dev/prune-local.ts --delete`」；本地模式下这行会写「本地模式下这就是唯一存储」，可回收恒为 0。
- **本轮实跑**：`--dry` 493 个文件 382.5MB → 已在桶里 220 个 177.2MB / 待补推 0 / 本地孤儿 273 个 205.3MB（都是已删作品的 `hls` 目录，24 个 id 在 `videos`、`video_assets` 里都查不到行）。`--delete` 清 220 个（177.2MB，桶内 220 个对象一个没少）→ `--delete --orphan --scratch` 再清 273 个孤儿（205.3MB）+ 9 个 `_*` 验收目录（45.5MB）。本机 `storage` 从 **629.8MB → 201.7MB**，剩下的全是 `uploads/`（158 个原片 201MB，按需求文档 15.5 留 90 天，本脚本不碰）+ avatars/profile-covers/tmp 三个小目录。
- **验收**：新增 `scripts/check-local-prune.mjs`（**22 项**，不造视频，约 1 分钟）—— ①dry 三档都在 ②可清档 ③待补推档 ④本地孤儿档 ⑤下划线目录单独报 ⑥dry 不动盘 ⑦`ARCHIVE_KEEP_LOCAL=1` 拒绝删 ⑧`STORAGE_DRIVER=local` 直接不干活 ⑨`--delete` 只删已在桶里那批并打印复核 ⑩可清文件真删了 ⑪本机独有的两个文件一个没动 ⑫临时目录没被动 ⑬桶一个对象没少 ⑭`--orphan --scratch` 才扩范围 ⑮`--orphan` 也不删「待补推」那份 ⑯库里的账全程不动 ⑰`localDisk` 与独立 fs 走查一致 ⑱`reclaimFiles` 与「本地 ∩ 桶」独立复算一致 ⑲–㉑卡片多出这一行、桌面 1280 与手机 390 都不横溢 ㉒**全部 24 条在架作品的成片/三档切片都在桶里**（本机副本删干净也照常播）。截图 `design\v85-local-disk.png`。
- 踩坑：`process.exit(2)` 经过 `pnpm exec tsx` 会被 pnpm 统一改写成退出码 1（还会附一句误导性的 `Command "tsx" not found`），所以验收里只能断言「非 0 退出 + 提示文案」，不要断言具体码值。
- 留白：① 那 31 条「已丢失」缺件（库里资产行、桶和本机都没有）仍没删行 —— 删行等于把账改成「一致」，是否要动是产品决定；② 桶生命周期规则仍未配（需求文档 15.5）。

### 三·五十八、缺件清账（v86）

- **为什么做**：v85 把本机那 382MB 清完了，但后台对账仍写着「52 / 82 主件在桶里 · 缺件 30 条」，账永远不绿。那 30 条全是**库里登记了 key、桶里没有、本机也没有**的资产行（早先删测试作品只删了作品、没删资产行），它们既不占空间也播不出来，只是把对账的数字拖成红色。v86 决定：**按「有没有人引用」分两档，没人引用的才允许清行**。
- **判据**（`apps/worker/src/dev/resolve-missing.ts`）：只处理 `outputs/`、`covers/` 两个前缀 → 先 `tosListObjects` 拿桶 key，再拉 `video_assets` 全表筛出这两个前缀的行 → 「桶里没有 + 本机 `STORAGE_ROOT/<key>` 不存在或 0 字节」= 缺件。引用关系**全量**查四张外键表：`videos.output_asset_id`、`videos.cover_asset_id`（含 draft/private 等所有状态）、`diagnoses.asset_id`、`clips.asset_id`、`video_images.asset_id`。分两档：
  - **可清账 `unused`**：没人引用 —— 删这行不会让任何页面变空；
  - **不许清 `referenced`**：还被指着，逐条打印 `key ← 作品「标题」（draft）/ 诊断 abcd1234 / 切片 xxx / 图集 xxx`。
- **`--delete` 的三重复核**：真要删的行，删前逐条再查一遍「桶里仍没有 + 本机仍没有 + 仍无引用」，三条同时成立才 `delete`；外键也会兜底，撞上就 catch 成「跳过（数据库拦下）」而不是整批失败。默认 dry 只列账，`--limit N` 控制清单条数。删完打印复核行「库里 outputs/covers 资产行 N 条（删前 M 条），桶内 K 个对象，仍缺件 X 条」。
- **页面上看得见**：`GET /api/admin/storage` 的每条缺件多一个 `referenced` 字段，顶层多 `missingUnused`（可清账条数）。后台「存储对账」卡片的缺件段多一行「其中 **N 条**桶和本机都没有、也没被任何作品/诊断/切片/图集引用（历史测试数据），可清账：`… tsx src/dev/resolve-missing.ts --delete` —— 被引用的一条都不会删」。页面口径与脚本口径**逐条对齐**（同样查四张外键表），所以卡片说「可清账 30 条」时脚本删的就是那 30 条。
- **本轮实跑**：dry 出 `库里 outputs/covers 资产行 82 条 · 桶里在 52 条 / 缺件 30 条 → 可清账 30 条 0 B / 不许清 0 条`，30 条全是 15 个已删测试作品的成对 `outputs/<uuid>.mp4` + `covers/<uuid>.jpg`，`size_bytes` 全 0。`--delete` 后库里剩 52 条资产行、桶内 52 个对象（一个没动），缺件归 0，对账从「52 / 82」变成「52 / 52 全在」。
- **验收**：新增 `scripts/check-missing-resolve.mjs`（**16 项**，不造视频，约 1 分钟）—— ①`missingUnused` 是缺件的子集 ②dry 打印两档统计与「未加 --delete」 ③没人引用的那条落在「可清账」 ④被草稿作品指着的那条落在「不许清」并带引用来源 ⑤dry 不动账 ⑥卡片出现「其中 N 条…可清账」与命令 ⑦桌面 1280 不横溢 ⑧手机 390 不横溢 ⑨`--delete` 只删可清账那档并打印复核 ⑩可清账那条真没了 ⑪被引用那条安然无恙 ⑫引用它的草稿作品没被动 ⑬桶一个对象没动 ⑭删完 `missingUnused` 归 0、缺件只剩被引用那条 ⑮缺件清单不再有可清账 key ⑯被引用那条标 `referenced`。页面断言放在删除**之前**（清完就没「可清账」提示了）。截图 `design\v86-missing-cleanup.png`（清账前：缺件两条、提示可清账 1 条）、`design\v86-missing-green.png`（清账后：52/52 全在、0 缺件、0 孤儿）。
- 踩坑：`--limit` 只控制**清单打印条数**，不影响统计与删除范围；dry 时若把 `--limit` 设成 10，30 条可清账只列 10 条，容易误以为只有 10 条 —— 核对总数看统计行，不看清单行。
- 留白：① 缺件行删了之后 `video_assets` 里那批 id 就永久没了，若后续想「补件」得重新上传（本轮 30 条都是 size 0 的测试残渣，无补件价值）；② 桶生命周期规则仍未配（需求文档 15.5）。

### 三·五十九、一键补推可补推缺件（v87）

- **为什么做**：v86 把「桶和本机都没有」的废行清了，但另一类缺件一直只能手工救：**库里有行、桶里没有、本机还留着一份**（出片当时 TOS 抽风、或 `--delete` 之前的老片）。这类不用删、只该补回去，可过去的路径是「开终端 → `. scripts\env.ps1` → `push-to-tos.ts`」，忘一步就报「TOS 未配置」。v87 把它做成后台一个按钮。
- **接口**：`POST /api/admin/storage/push`（admin only，`runtime = nodejs`，`force-dynamic`）。判据与对账卡片**同源**：直接吃 `auditStorage()` 算出来的 `recoverable` 清单，页面说能补的那几条就是它会推的那几条。单次最多 20 条（几百 MB 的成片一口气推会把请求拖死），超出部分留在 `remaining` 里让运维再点一次。
- **四道闸**（每条独立判，坏一条跳过一条，不影响别的）：①`STORAGE_DRIVER` 不是 `tos` → 整单 400（本地模式下「桶」就是本机盘，推等于自欺欺人）；②key 必须落 `outputs/`\|`covers/` 且 `resolveStoragePath` 不许跳出 `STORAGE_ROOT`（防路径穿越）；③本机文件必须存在且 `size > 0`（别把 0 字节残片推上去冒充）；④推之前再 `tosHead` 一次，桶里有就「跳过（桶里已经有了）」—— **幂等，可反复点**。
- **推完立刻校验**：`tosHead` 拿到的大小必须与本机一致，不一致记「失败」并把两个数字都写进 `reason`（上传静默截断比报错更难查）。content-type 按扩展名给（mp4→`video/mp4`、jpg→`image/jpeg`、m3u8→`application/vnd.apple.mpegurl`、ts→`video/mp2t`、vtt→`text/vtt`），不给 `octet-stream`，否则浏览器播放器可能不认。缓存头沿用 `private, max-age=31536000, immutable`（key 带 uuid，内容不变）。
- **只增不删**：不写库、不删本机文件、不动桶里已有对象。所以按钮不套二次确认 —— 点错也不会丢东西。
- **页面上看得见**：`GET /api/admin/storage` 的缺件条目多 `localSize`（本机那一份的真实字节数，历史行 `size_bytes` 常是 0，不能用它报体积），顶层多 `missingRecoverableBytes`。卡片在缺件段里渲染客户端组件 `admin-storage-push.tsx`：一颗「**补推这 N 件 · X MB**」按钮 + 一句「只增不删，可反复点」，点完就地显示「补推 N 件（X MB）· 跳过 K · 失败 M」，再 `router.refresh()` 重算对账（按钮随之消失）。
- **验收**：新增 `scripts/check-missing-push.mjs`（**16 项**，造 2 个小文件，约 1 分钟）—— ①两条假缺件都进「可补推」且报得出体积 ②`localSize` 是本机真实大小（不是库里那个 0）③补推前桶里确实没有 ④匿名 401 ⑤普通用户 403 ⑥卡片出现「补推这 N 件 · X」按钮 ⑦按钮旁说明含「只增不删」⑧桌面 1280 不横溢 ⑨点按钮后界面回报「补推 N 件（X）」⑩补推完按钮消失 ⑪桶里两个对象都在且大小与本机一致 ⑫content-type 对（video/mp4 + image/jpeg）⑬本机那份没被删 ⑭库里的资产行没被动 ⑮这两条不再是缺件、`present` +2 ⑯再点一次幂等 `pushed=0`。截图 `design\v87-push-before.png`（52/54 + 「补推这 2 件 · 243.2 KB」）、`design\v87-push-after.png`（54/54 桶与库一致，本机那 2 个文件变成「可回收」）。
- 踩坑：①接口用 `ok()` 返回时字段是**铺在顶层**的（`{ok:true, pushed, ...}`），客户端第一版按 `body.data.pushed` 取，直接 `undefined` 抛异常 → 连 `router.refresh()` 都没执行，表现为「点了没反应、按钮还在」；②`router.refresh()` 之后要对账重算（要重新扫一遍桶），验收里必须轮询等按钮消失，固定 `sleep(2200)` 会假失败；③`pg` 可能悄悄挂掉（`/api/health` 回 `db: down`），跑验收前先 `pwsh -File scripts\db.ps1 status|start`。
- 留白：① 只补 `outputs/`/`covers/`，HLS 切片目录不在补推范围（切片的认主规则由 `storage-gc` 管，七零八落补容易补错档）；② 桶生命周期规则仍未配（需求文档 15.5）。

### 三·六十、在架缺件巡检：能救的补回去，救不了的摘下来并告诉作者（v88）

- **为什么做**：v84~v87 一直在「把账算清、把能补的补回去」，但有一类账算清了却始终没人动手 —— **坏的是在架作品**（`status=published` 且 `visibility=public`）。这种缺件别人一点开就是黑屏，系统只在后台亮个红数字，作者也毫不知情。v88 补上这一环：能救的自动救回来，救不了的主动摘下来并通知作者。
- **脚本**：`apps/worker/src/dev/heal-missing.ts`。判据与对账卡片**同源**（`live = published + public`，引 `outputs/`\|`covers/` 两个前缀），只看在架作品的成片（`outputs/`）与封面（`covers/`），一条作品缺哪几件逐件列出，然后分两档：
  - **本机还有 → 补推**：复用归档的 `pushFiles({ skipExisting: true })`，推完再 `tosHead` 逐件复核（桶里真有了才算修好，上传静默截断比报错更难查）。作品不动，仍在架。
  - **桶和本机都没有 → 只能下架**：`visibility` 改 `private`（**`status` 仍是 `published`** —— 审核状态是另一回事，缺文件不等于审核出了问题），给作者写一条 `video_offline` 通知，并留 `audit_logs`（`action=video.unpublish_missing`，`actor_id` 为空表示系统动作）。
- **默认不发威**：不带参数跑只列账。`--push` 与 `--unpublish` 必须分别显式给 —— 下架会改变用户可见状态、会打扰作者，不能顺手一起做；`--limit N` 试水。
- **三条安全闸**：①`STORAGE_DRIVER` 不是 `tos` 直接退 0（本地模式下「桶」就是本机盘，缺件判定全错）；②只碰 `outputs/`/`covers/`，绝不推 `uploads/`；③`--unpublish` 只对「桶和本机都没有」的成片生效，且不碰 `status`。
- **页面上看得见**：`auditStorage()` 顶层多 `missingInUseRecoverable` / `missingInUseLost`（在架缺件再拆两档）。缺件条目的标签从含糊的「在架缺件」改成 **「在架 · 可补推」/「在架 · 只能下架」**；缺件段多一行「在架缺件 N 件（别人点开就是黑屏）：补推能救 X 件；补不回的 Y 件要转私密；`… tsx src/dev/heal-missing.ts --push --unpublish` 一次做完」。
- **作者那边能看见**：消息页新增 `video_offline` 分支（**新增通知 type 必须同时改 `app/messages/page.tsx` 的 `Payload`/`items` 与 `components/notification-feed.tsx` 的渲染分支** —— 那个 `else` 兜底会把未知 type 全部显示成「诊断完成」，不改就会变成一句莫名其妙的话）。渲染成「作品已转为私密」+《片名》+ payload 里那句人话解释 + 两个入口（去我的作品重新上传 / 去创作台）；顶栏统计多一个「转私密」chip；点开这条消息跳 `/me`。
- **验收**：新增 `scripts/check-heal-missing.mjs`（**18 项**，约 2–3 分钟）—— 造两条在架作品：A 成片本机有、桶没有；B 桶和本机都没有。断言：①两档数字对得上 ②两条都被认成在架引用 ③不带参数只列账 ④dry 后 B 仍 public、作者零通知、桶里仍没有 A ⑤dry 点名了「只能下架」那条 ⑥`--push` 真把 A 推进桶且大小一致 ⑦A 继续在架 ⑧补推不给作者发通知 ⑨`--push` 只补不摘（B 还在架）⑩`--unpublish` 把 B 转私密且 `status` 仍是 published ⑪作者收到 `video_offline` 且 payload 带人话说明 ⑫通知里带缺失的 key ⑬`audit_logs` 有记录且 `actor_id` 为空 ⑭重复跑 `--unpublish` 幂等（通知与审计都只有 1 条）⑮B 掉出「在架缺件」⑯消息页渲染成「作品已转为私密」而不是「诊断完成」⑰消息里解释了原因并给重传入口 ⑱顶部出现「转私密」chip。截图 `design\v88-msg-offline.png`。
- 踩坑：①通知渲染的 `else` 兜底（见上）—— 新 type 不改两处就会串成别人的文案；②`--push` 之后必须复核 HEAD，`pushFiles` 的 `skipped` 里可能混着「桶里其实有但 HEAD 通」的情况，光看返回值会误报成功；③跑 worker 的 tsx 要跟 web 同一套 `.env`，验收脚本直接把 `.env` 铺进子进程环境（不要依赖 `env.ps1`，`spawnSync` 拿不到父 shell 的变量）。
- 留白：① 下架只改 `visibility`，不重建 HLS、不删库里的资产行（留着证据，作者重传后是另一条）；② 巡检是手动脚本，还没挂到定时任务（等有真实用户量再说，现在缺件是运维事件不是常态）。

### 三·六十一、提示词套餐：成套写法能存、能看、能一键套，且永不售卖（v89）

- **为什么做**：`prompts` 表从需求 v0.18 起一直零引用 —— F-5.8 要的是「成套提示词 + 参数 + 实测样片 → 可收藏、可一键套用的**免费**内容（作者署名）」，而社区里最值钱的东西（一套真能复现的写法）恰恰没地方放。v89 把它补上，也是 PRD 里 Prompt 这一半的最后一块。
- **数据层**（迁移 `0027_prompt_likes`，已施加 `daoyan_dev`）：新建 `prompt_likes(user_id, prompt_id)` 双列主键 + 两个 cascade 外键 + `prompt_likes_user_time_idx`；加 `prompts_hot_idx(visibility, like_count desc, copy_count desc)` 与 `videos_prompt_idx`。**`videos.prompt_id` 早在表上但一直没人写过值**，从这一版起「这条片用了哪份套餐」有据可查。表里**没有价格字段**，也没有下单接口 —— 收费那条路只属于会员订单（v82），套餐一律免费。
- **服务层** `apps/web/lib/prompts.ts`：`hydrate()` 一次补齐作者（昵称/头像）、实测样片（挂这份套餐、且 `status=published` + `visibility=public`，每份最多 3 条）、我收藏了没；`fetchPrompts()` 排序两种 —— **最有用**按 `like_count*2 + copy_count` 降序（收藏比套用权重更高，因为收藏是「留着以后用」），**最新**按时间；`createPrompt()` 卡标题 4–60 字、正文 20–6000 字，`params` 只留五字段白名单（`tool/aspect/durationSec/shots/sampleVideoId`），**`sampleVideoId` 只认自己的作品**（别人的作品不绑定、也不改那条作品）；`usePrompt()` 返回全文并 `copy_count +1`；`togglePromptLike()` 一删一插，`like_count` 走 `greatest(x-1, 0)`，点不爆。
- **接口四个**（都 `runtime="nodejs"` + `force-dynamic`）：`GET/POST /api/prompts`（匿名可读、登录才能发，发前 `assertCanInteract`）、`GET /api/prompts/[id]`（**私密套餐旁人 404**，不泄露存在性）、`POST /api/prompts/[id]/copy`（**匿名也能套用** —— 内容免费，只是不计数归属）、`POST /api/prompts/[id]/like`（要登录）。
- **前端**：`/prompts` 套餐墙（hero 第一句就是「这里没有价格，也不卖模板」，两枚排序 tab，卡片带参数 chips、作者署名、被套用/被收藏计数、实测样片缩略图、两个按钮）、`/prompts/[id]` 详情（正文全文等宽展示、参数、样片网格、三个动作：一键套用 / 收藏这套 / 只复制全文）、侧栏新增「套餐」入口（`I.pack`）。样式独立成 `app/prompts.css`（720px 以下单列、详情正文限 46vh）。
- **写出套餐的入口在创作台**：分镜稿底部「存成提示词套餐」—— 把每镜拼成 `【镜 N · 景别 · 运镜 · 秒】+ 该镜提示词`，默认标题 = 风格 + 镜数 + 秒 + 工具名，点一下存成公开套餐并给「去看看 →」。
- **闭环回到创作**：点「一键套用」先把全文写进剪贴板、`copy_count +1`，再带 `?fromPrompt=<id>` 跳创作台；创作台顶部一条横幅说清「你在套用哪份、提示词已复制、这条片会挂上它」，另有「这条片不用它」的退出口；交片时 `POST /api/videos` 带 `promptId`（`resolvePromptForVideo()` 验「存在且公开，或就是自己的」）。作品页因此在描述下面多一行「这条片用了提示词套餐《…》」，点回套餐详情 —— **实测样片是自动长出来的**，不需要谁手工挑。
- **验收**：新增 `scripts/check-prompts.mjs`（**25 项**，约 2 分钟，不造素材）—— 匿名可读/写操作 401、长度卡得住、params 白名单（塞进去的杂字段不落库）、私密 404 且不进列表、套用计数与返回正文一致、匿名可套用、私密匿名套用 404、收藏 toggle 一加一减不点爆、匿名收藏 401、「最有用」把两赞的排前、样片只认已发布公开（转私密后消失）、拿别人的作品当样片不认、套餐墙文案与两枚按钮、详情全文与样片、点「一键套用」真的带 `fromPrompt` 进创作台且横幅点名、手机 390 单列不横溢。截图 `design\v89-wall.png`、`v89-detail.png`、`v89-wall-mobile.png`。
- 踩坑：① 断言「brief 里说能补的」这种跨层数字前面已经踩过，这次同类坑是**详情接口的形状**：`ok()` 把字段铺在顶层，但这里刻意包了一层 `{prompt: {...}}`（与列表的 `{items}` 对齐），验收脚本按 `body.prompt.samples` 取才不会踩空；② 私密套餐的 404 是「不泄露存在性」的硬口径，别改成 403（403 等于告诉对方「这 id 存在」）。
- 留白：① 「我收藏的套餐」列表页还没做（`fetchMyPromptLikes()` 已就位，暂无入口）；② 套餐不能编辑/删（写错只能重新发一份）；③ 没有按工具/画幅筛与搜索。

### 三·六十二、套餐能改、能撤、能筛：写错了不用重发一份（v90）

- **为什么做**：v89 的套餐墙有三处「只有入口没有出口」—— 写错一个字只能重新发一份（旧的还挂在墙上）、收藏了没法找回来（`fetchMyPromptLikes()` 写好但零调用）、套餐一多就只能靠时间排（找不到「可灵做的、竖屏」那批）。v90 一并补齐，同时定死一条**撤下的口径**（见下）。
- **服务层** `apps/web/lib/prompts.ts`：`fetchPrompts()` 增加 `filter: {tool, aspect, q}` —— `tool`/`aspect` 精确比对 `params->>'tool'|'aspect'`，`q` 命中标题或正文（`ilike`，**用户输入的 `% _ \` 自己转义**，不让搜索框变成通配符）；新增 `fetchPromptTools()` / `fetchPromptAspects()` —— `distinct + group by` 只列**真有内容**的工具与画幅（点进去不会是一张空墙），并按「套用×2 + 收藏」排常用度；`updatePrompt()` 复用创建时的长度校验（4–60 / 20–6000）与 params 白名单，**归属校验失败一律当不存在**；`retirePrompt()` 的分支见下。
- **撤下的口径（重要，别改回去）**：先数 `videos.prompt_id` 引用数。**没作品挂着 → 真删**（连 `prompt_likes` 一起清，否则收藏页会留一个点不开的壳）；**有作品挂着 → 只把 `visibility` 改 `private`**（墙上撤下、旁人 404，但「这条片用了哪套写法」的记录留着，不替别人抹掉证据），返回 `{unlisted:true, samples:N}` 由前端照实说。
- **接口**：`GET /api/prompts` 支持 `?tool=&aspect=&q=`（三个可叠加，`filter` 原样回显便于排查）；`/api/prompts/[id]` 新增 `PATCH`（标题/正文/params/可见性）与 `DELETE`（撤下），**非作者一律 404**。匿名改删 401。
- **前端**：`/prompts` 顶部加一条筛选带 —— 搜索框（GET form，带 hidden 的 sort/tool/aspect 一起提交）+ 两行 chips（写法 / 画幅，各带条数），排序链接 `wallUrl()` 会把当前筛选带上，**切排序不丢筛选**；筛空时的文案与「还没人存套餐」分开写（前者给「清掉筛选，看全部」）；登录后 hero 下面一行「我收藏的套餐（N）」。
- **新页 `/me/prompts`（我收藏的套餐）**：按收藏时间倒序、复用同一张 `PromptCard`（`liked` 强制 true，避免「已收藏还能再收藏」的怪状态），空态引导回墙；说明里点明「收藏是留着以后用，不是点赞」。**入口只挂在套餐墙自己身上** —— `/me` 体系正在被另一路改动，没动 `me/page.tsx`。
- **`components/prompt-owner-actions.tsx`（作者操作台）**：详情页作者身份下多一条「这是你写的 · 改一下 / 撤下这份套餐」。展开是内联编辑（标题 / 正文 / 可见性两档，文案说人话）；**撤下做两步点按**（先变红问「确定撤下？再点一次」，5 秒不点自动收回），**不用 `window.confirm`** —— 手机上 confirm 会被拦掉，弹不出来就等于误删；撤完按服务端返回的 `unlisted` 分两种说法。
- **验收**：`scripts/check-prompts.mjs` 从 25 项扩到 **54 项**（约 3 分半）—— 新增 12 项接口层（匿名改删 401、非作者 404 且改名没落库、长度仍卡得住、改私密后旁人 404 与墙上消失再改回、按写法/画幅/关键词筛、写法+关键词叠加、筛空不给全量兜底、`%` 不作通配符）与 17 项页面层（筛选项只列有内容的、点「可灵」URL 带 tool= 且只剩那种写法、切排序保留筛选、搜「雨夜」不带出「四镜」、筛空文案区别于空墙、收藏页标题/面包屑/已收藏态/取消后消失、作者面板默认收起与带出原值、撤下第一次点只变红且库还在、真删清收藏行、有引用只转私密且 `samples>=1`）。截图 `design\v90-filter.png`、`v90-mine.png`、`v90-owner.png`。
- 踩坑：① `filterWhere()` 里的 `ilike` 必须自己转义，`likePattern()` 一次把 `\ % _` 都包了，否则搜一个 `%` 会返回整面墙；② `fetchPrompt()` 早就 `select` 了 `visibility` 却没收进返回对象，作者面板因此会把「私密」套餐默认显示成「公开」—— 这一版把它挂到 `PromptCard.visibility` 上（可选字段，只有详情带）；③ 页面上「今天/昨天/N 天前」的格式化**不能用 `lib/me-format.ts` 的 `timeLabel`**（那是另一路未跟踪的文件，被引用就会让别人的 clone 构建失败），各自页面里写 5 行本地实现。
- 留白：① 撤下时不发通知给「收藏过的人」（收藏页里那次消失是静默的，等有量再说）；② 编辑不支持改「实测样片」的绑定（样片是交片时挂上来的，改绑容易造假）；③ 筛选没有分页，`limit` 仍封在 60。

### 三·六十三、20 个行话，每个配一张示意图（v91）

- **为什么做**：需求 F-9.1 从第一版就写着「浮层给 3 行内解释 **+ 1 张示意图**」，但一直靠「文本 + 指回知识卡」顶替，需求文档里两处都标着「**还欠**：浮层里的示意图」。v91 把它补齐：**20 个术语一个不缺，各一张图。**
- **为什么是画出来的矢量图，不是 20 张位图**（这个选择别改回去）：① 20 张 PNG 会把首屏拖垮、还得做懒加载与占位；② 这些词讲的都是**位置关系**（景别是框套框、轴线是两个人的连线、三分法是四条线），矢量的线条比生成图更准，也不会画错手指；③ 六套皮肤换色时图要跟着换，`fill/stroke` 全走 `var(--accent)/var(--line2)/var(--ink2)/var(--bad)`，换皮肤不用重画。全部内联在 HTML 里，**页面零位图请求**。
- **`apps/web/content/term-diagrams.tsx`**：五个小工具（`Svg` 画布 / `Frame` 取景框 / `Stick` 火柴人 / `Arr` 带箭头的线 / `Defs` 箭头 marker）+ 20 个绘制函数 + `DRAW` 表 + `export const DIAGRAM_IDS`（给验收核对用）+ `TermDiagram({ id })`。统一 `viewBox="0 0 168 96"`，每个 `role="img"` 配一句说人话的 `aria-label`（读屏念得懂，不是复读术语名）。
- **接进哪里**：① 词典页每张卡改成**左图右文**（`.gcard-top`：图 168 宽固定，不随卡宽撑满；720 以下竖排成图上字下，图限宽 240）；② 正文浮层里术语标题下面多一块 `.tt-fig`（跟着卡宽缩放到 268×153，卡整体仍被夹在视口内）。
- **顺手修掉一个真 bug（v55 就埋着的）**：术语 `<button>` 常常嵌在「整卡都是链接」的知识卡里（`<a class="lcard">` 包着正文）。原来 `onClick` 只做 `setOpen`，没拦默认行为 —— 浏览器会顺手把外层链接激活，**点术语直接跳进课程页，浮层根本没机会展开**。v91 在 `onClick` 里补 `preventDefault + stopPropagation` 之后才真正能点开。这个 bug 靠肉眼很难发现（跳过去看着「像正常行为」），是验收脚本把「点了没浮层、但页面 URL 变了」摊开才揪出来的。
- **验收**：`scripts/check-term-diagrams.mjs`（**26 项**，约 1 分半，纯读页面，不碰数据库、不造数据）—— 静态层：20 张图一个不落、20 条唯一 aria-label、viewBox 全一致、HTML 里没有 `<img>`、图上 0 处 `#hex`；桌面层：图真渲染出 168×97、卡片里不撑满、1280 不横溢、`stroke` 被解析成实色、切 `paper` 后线条 `rgb(255,90,44)→rgb(37,99,235)` 撤掉又复原、术语等水合完再点、点开浮层、浮层里有图（268×153）、浮层不越界、图也带 aria-label、Esc 收得起、截图时卡还在；手机层（390）：图限宽 ≤240、卡片竖排不横溢、浮层带图仍落在屏内且不把页面顶宽。截图 `design\v91-glossary.png`、`v91-term-tip.png`、`v91-glossary-mobile.png`。
- 踩坑：① `element.click()` 在 headless Chrome 里**不进 React 的事件系统**（`.term` 毫无反应，但 `__reactProps.onClick` 明明在），要 `dispatchEvent(new MouseEvent("click", {bubbles:true, cancelable:true}))` 才走委托；② `/learn` 首屏配图多，水合比词典页慢，没接管完就点只会被当成一次空点击 —— 验收里先轮询 `__reactProps.onClick` 再点；③ 浮层是 `position:fixed`，整页截图（`captureBeyondViewport`）会把卡片画到错的位置，而且截图前顺手 `scrollTo(0,0)` 会触发「一滚就收」把卡自己收掉 —— 浮层截图改成只截首屏、不动任何布局；④ JSX 文本里写 `\uXXXX` 不会转义，会原样输出；⑤ `noUncheckedIndexedAccess` 下 `[[84,84],[140,46]].map(([x,y])=>)` 报 possibly undefined，坐标数组要显式标 `as [number, number][]`。
- 留白：① 20 张图是**手写的坐标**，不随术语文案变（改词义要先看图对不对得上）；② 图里没有文字标注（只有图形 + `aria-label`），手机上看小图靠标题理解；③ 浮层里图与「看的时候」两行的排布在 320 宽以下会偏挤。

### 三·六十四、「不感兴趣」开始管排序，刷片流里插上学习钩子（v92）

- **为什么做**：v79 把「不感兴趣」做成了**只排除、不打分**——划过的那条不再出现，但同作者的其他片子照旧按热度顶着；v60/6.4 一直欠着的两件事（「负反馈进排序」「每 5–8 条插学习钩子卡」）也就一直挂着。v92 一次收掉：**负反馈从一个 `not exists` 过滤，变成参与排序的信号；动态流里按固定间隔插两种卡。**
- **降权怎么做（这个公式别随手改）**：`final = base ÷ (1 + 0.8 × 你划过这个作者的条数) ÷ (1 + 0.4 × 你划过同类型的条数)`，`base = (点赞×3 + 互评×5 + 1) ÷ (发布小时数 + 2)^0.7`。作者级 0.8 罚得重（你不喜欢这个人）、类型级 0.4 罚得轻（你不喜欢这类东西）；**只降权、不隐藏**（被划的那条仍在库里、作品页还能开）。`lib/discover.ts` 里 `MUTE_AUTHOR_WEIGHT` / `MUTE_KIND_WEIGHT` 两个常量是唯一出口。
- **为什么要多取三倍候选**（`POOL_FACTOR=3`）：降权后的名次必须**重排**，而 SQL 只能按 `base` 排——只取 `limit` 条再重排，等于「在已经错了的 20 条里换个顺序」，会把真正该顶上来的东西挡在外面。所以 SQL 取 `limit×3` 条，在 JS 里按 `final` 复排后切回 `limit`。**`mutes.total === 0` 时完全不重排**，保持 SQL 原序（没划过的人拿到的就是原来的推荐）。
- **接口要说清自己怎么算的**：`GET /api/discover` 每条多返回 `kind / baseScore / score / authorMutes / kindMutes`，顶层多返回 `mutes:{total,authors,kinds}`；带 `?ignoreMutes=1` 就关掉降权（给验收做「同数据前后位次翻转」的对照，也方便调算法）。页面上把公式原文摊开写，并给 `/me/mutes` 的恢复入口 —— 用户看得见自己为什么被降权、也知道怎么撤销。
- **钩子卡两型轮流**：`content/feed-hooks.ts` 的 `HOOK_EVERY=6`，`interleaveHooks(items, every, topic)` 每 6 条插一张，**条目不足 6 条一张都不插**（一屏三条片子配一张课卡像广告）。有今日命题时按 `学习卡 / 命题卡 / 学习卡 / 命题卡…` 交替：① `learn` 卡按 `ALL_CARDS` 顺序轮、指向 `/learn/<slug>`；② `topic` 卡就是 F-4.12 那句「这道题你也能交」，取首页同口径的今日命题（当天命题优先、否则兜底常驻题）指向 `/topic?t=<id>`，那页上有「我也要交」直接进创作台 —— **不另造 `/topic/[id]` 路由**。两型的引子/动作/左缘色都不一样，一眼分得开（命题卡左缘走正文色、动作加粗，学习卡左缘走主色）。
- **位置是确定的，不随机**：同一批数据每次都在第 6/12/18 条之后，验收数得出来 `ceil(n/6)-1` 张。
- **验收**：`scripts/check-discover-hooks.mjs`（**34 项**，约 2 分钟，会造 4 个账号 + 4 条文字作品，末尾自动恢复）。降权半边：候选剔除、`mutes.total`、`authorMutes`、分数能复算、位次真的翻转（`B1` 从 #4 到 #3、`A1` 从 #0 掉到 #7）、`?ignoreMutes=1` 复原、不隐藏、页面三处文案、恢复后回到原状。钩子半边：数量 `ceil(n/6)-1`、两型交替、知识卡不重复、两型 href 各归各、卡高 127/148 不与作品行混淆、点知识卡进 `/learn/l1-1`、点命题卡进 `/topic?t=<id>` 且页面上有「我也要交」、`390` 竖排不横溢、关注流只有 1 条时不插卡。截图 `design\v92-hooks-desk.png`、`v92-hooks-mobile.png`。
- 踩坑：① 客户端**不能自己重算 `base`** 去和服务端的 `baseScore` 比 —— 两条请求之间时间在走，`(小时数+2)^0.7` 的分母变了，误差必然超过 `1e-6`；断言要用接口返回的 `baseScore` 复算 `final`。② 同类型降权是**设计如此**：viewer 划掉的是文字作品，另一个作者的**文字**作品也吃到那 0.4（`8.35 = 11.70/1.4`），断言别写成「别的作者丝毫不变」。③ `DELETE /api/mutes` 只认 **query 参数**（`?videoId=` / `?all=1`），发 JSON body 会 400。④ 验收里先点过知识卡、页面已经跳到 `/learn/...`，再想点命题卡得先 `Page.navigate` 回推荐流，否则 `querySelectorAll(".hook")` 是空的（返回 `{ok:false}`，报出来只有两个 `undefined`）。⑤ `.next-v9x` 一旦被「后台任务」写过，文件会挂上沙箱 ACL，之后前台再 `next build` 直接 `EPERM: .next-v91\trace`；`icacls /reset` 也救不回那一个文件，**换一个 distDir 目录最省事**（这次起 `.next-v92`，已进 `.gitignore`）。
- 留白：① 钩子卡是**固定间隔**插，不看内容相关性（不知道你在看什么，也就不会给你推「刚好对上」的那张）；② F-4.12 还有一句「直接跳对应作业」，当前落点是命题页 + 「我也要交」，没有「一键带着命题标题进创作台」的深链（`/upload?topic=…` 未做）；③ 同类型降权对「文字作品」偏重 —— 划掉一条文字心得，会让所有文字作品都吃 0.4，是否收窄到「只按文字/视频大类」还要产品拍；④ 钩子卡没有曝光/点击埋点，暂时无法回答「插了到底有没有人点」。

### 三·六十五、钩子卡装上埋点，看板能回答「插了到底有没有人点」（v93）

- **为什么做**：v92 把学习钩子卡插进了动态流，但**它是瞎的** —— 插了几张、被看到几次、点了几次，谁都不知道。看板里「精选曝光 → 点击」早就有了（v64），钩子卡没有，等于新功能上线不带走查。v93 只补这一块：**两个事件 + 一行三张卡**，不动插卡逻辑、不改命中文案。
- **曝光只在「真的被看到」时记**：`components/feed-hook.tsx` 从服务端组件改成 `"use client"`，用 `IntersectionObserver`（`threshold: 0.5`）盯着卡自己 —— **卡有一半进视口才算一次曝光**，记完立刻 `disconnect()`。这样「页面一打开就把首屏外所有卡的分母全灌上」不会发生，分母才有意义。浏览器没有 `IntersectionObserver` 的老环境直接 fire 一次（宁可多算，不能让数据缺口）。
- **同一张卡一屏只记一次**：走 `trackOnce("hook_impression:<cardKey>")`，key 带卡自己的 `kind:code`。滚走再滚回来不重复记 —— 否则用户来回抖两下，CTR 立刻被自己刷低。点击走 `track("hook_click")`，用 `fetch(..., {keepalive:true})`，**点完立刻跳页也发得出去**。
- **两个事件必须进白名单**：`app/api/events/route.ts` 的 `NAMES` 是硬白名单，名单外的名字直接丢（前端不报错）。v93 加了 `hook_impression` / `hook_click` 两条，`lib/track.ts` 的 `TrackName` 联合类型同步加 —— 前端要 `tsc` 认、后端要收得下，两边少一侧都会静默丢数据。
- **看板口径：按「次数」不按「人数」**：`lib/admin-metrics.ts` 一条 `select coalesce(meta->>'kind','') as kind, name, count(*)` 把两型 × 两个事件一起捞出来，再在 JS 里算 `点击 ÷ 被看到`。跟「精选曝光 → 点击」同一个口径 —— 一张卡被看到算一次，不按人去重（`vid` 只用来验收和排查，不进比率）。三张卡：`hook-ctr`（两型合计，目标 ≥6%）、`hook-learn`（知识卡，目标 ≥5%）、`hook-topic`（命题卡，目标 ≥8%，命题卡更硬因为它直接把人送进创作台）。目标线定得比精选低一档：钩子卡是**打断阅读**的东西，转化天然比内容卡差。
- **窗口跟着看板走**：和别的卡一样吃 `since`（近 7 天），所以看完板的人看到的是同一段时间内的事，不会出现「这周插的卡配上周的分母」。
- **验收**：`scripts/check-hook-metrics.mjs`（**26 项**，约 1 分半，会造 2 个账号，其中一个 SQL 提成管理员；用完不清理，账号名带时间戳不会撞）。三层：① 接口层 5 项 —— 匿名能记曝光也记点击、白名单挡脏名字（返回 400）、`meta` 只留扁平标量；② 真浏览器层 10 项 —— 推荐流里真有 3 张卡、**不进视口不记**、进视口记且 `kind/target_id/target_type` 都对、滚走滚回来**不重复记**、第 2 张命题卡记成 `topic`、点卡记一条点击且 `meta.kind` 跟着走、**埋点没拦导航**（点完真进 `/learn/l1-1`）；③ 看板层 11 项 —— 管理员能开、新组在、三张卡在、**数值与库里现算的一致**（合计是两型相加、不是各自平均）、hint 写明「一半进视口才算看到」「一屏只记一次」、不出现「未标型」兜底行、非管理员 `404`、手机 390 三张卡都在这且不横溢、手机数值与桌面一致。截图 `design\v93-hook-metrics.png`（桌面，聚焦这一组）、`v93-hook-metrics-mobile.png`（390 竖排）。
- 踩坑：① 曝光是**匿名**的，库里只认 `meta.vid`；验收要先用 `Page.addScriptToEvaluateOnNewDocument` 把 `localStorage.qj_vid` 钉成固定值，否则分不清「这条是不是我这次打开页面记的」。② `element.click()` 在 headless 下不进 React 事件系统 —— 但这里恰好**要用 `dispatchEvent(new MouseEvent(..., {cancelable:true}))`**：`cancelable:false` 的话 `<Link>` 的 `preventDefault` 拦不住，页面会被原生导航整页刷掉，埋点请求跟着丢。③ 先点过知识卡之后，`querySelectorAll(".hook")` 在新页面上是空的 —— 要接着断言就得 `Page.navigate` 回推荐流。④ 看板整页截图 7477px 高，超过读图侧 6000px 上限，交付前要裁（这次裁的是「学习钩子卡」那块 1270×420；手机上同理，用卡片的 `getBoundingClientRect() + scrollY` 定位再裁）。⑤ 断言「数值对得上」要**从库里现算一遍**再比，不能写死 50% —— 事件数会随后续跑测试变。
- 留白：① 只有「次数」口径，没有「多少人点了」（去重版 CTR），人级视角要看是否值得再加一张卡；② 曝光只在推荐流记，关注流里的钩子卡没埋（那两处量太小，先不铺）；③ 只回答「点没点」，不回答「点了之后有没有留下来学完」——钩子卡 → 课程页 → 完课的三段漏斗还没串起来；④ 埋点依赖客户端 JS，关掉 JS 或用阅读模式看的人不进分母（这类人本来就看不到卡，影响不大）。

### 三·六十六、交片就挂上这一期：`/upload?topic=` 深链 + 投稿即挂命题（v94）

- **为什么做**：v92 把「这道题你也能交」的命题卡插进了动态流，v93 给它装了埋点，但 **F-4.12 那一句「直接跳对应作业」一直是半截** —— 命题页的「我也要交」跳的是裸 `/upload`，交出去的片子跟这一期毫无关系，专题墙上永远看不到他。v94 把这条链补整：**带着命题进创作台 → 顶部有一条「正在参加」→ 交完自动挂到这一期**。
- **新接口只吐该吐的**：`app/api/topics/[id]/route.ts`（`runtime="nodejs"`、`dynamic="force-dynamic"`）返回 `{ topic: { id, title, brief, shots, duration, ratio, deadlineLabel, closed, isFallback } }`，不存在就 `404` 带人话「这个命题不存在」。**不返回 `rules` 原始 JSON、不返回 `createdBy`** —— 创作台只需要那三条约束的展示值，把整包 JSON 泼给客户端等于把管理字段一起泼出去。
- **截止 / 规则一套口径**：新建 `apps/web/lib/topic-rules.ts`，把 `ruleOf(rules,key,fallback)`、`deadlineOf(deadlineAt)`（吃 `Date | string | null`）、`isJoinable(status, deadlineAt)` 拎出来，**不 import db（客户端也能引）**。专题页 `app/topic/page.tsx` 原来自己写了一份 `ruleOf` / `deadlineOf`，改成从这里引 —— 目的是让「页面上写还剩多久」和「接口判不判截止」永远是同一段代码，不会出现页面说能交、接口说挂了。
- **服务端把关三门槛，但不拦交片**：`apps/web/lib/topic-join.ts` 的 `resolveTopicForSubmit(raw, visibility)` —— ① 命题真存在；② `isJoinable` 为真（`status='open'` 且没过 `deadline_at`）；③ 作品必须是 `public`（专题墙只列公开作品）。任一不满足返回 `null`，**片子照交**，只是不挂。跟 `promptId` 同一套容错口径：用户点进来的那一刻页面已经告诉过他能不能挂，服务端不再二次弹能不能交。
- **投稿接口**：`app/api/videos/route.ts` 的 `ComposeBody` 加 `topicId?: string | null`，在解析 `promptId` 之后调 `resolveTopicForSubmit`，`insert` 时写 `topicId`（**`topicRank` 不写**，保持 null —— 手排位是运营的事）。埋点 `video_submit` 的 `meta` 加 `topic: topicId ? 1 : 0`，响应加 `topicJoined: !!topicId`，前端能直接确认「真挂上了」而不是猜。
- **创作台那条「正在参加」**：`app/upload/page.tsx` 新增 `JoinTopic` 类型与 `joinTopic` / `joinError` 两个 state；一个 `useEffect` 读 `?topic=` 后 `fetch(/api/topics/<id>)`。条内容是 **标题加粗 + `deadlineLabel` + 三个 chip（镜头数 / 时长 / 画幅）+ 一句该怎么做**，三态文案：正常「交片后自动挂到这一期，同题墙里就能看到。标题请自拟（别照抄命题）」、截止「这一期已截止 —— 片子照交，但不会挂进去」、私密「你选了「仅自己可见」—— 私密作品不进专题墙」。右侧「回看这一期」（跳 `/topic?t=`）和「不参加了」两个按钮，`leaveTopic()` 收起条并把 `?topic=` 从 URL 里 `history.replaceState` 抹掉（否则刷新又回来）。
- **取不到命题就降级**：`/upload?topic=坏id` 不白屏、不报警 —— 条不渲染，改成一条 `.draftbar[data-join-error]`「这期命题找不到了，照常交片就行」。
- **样式**：`app/upload.css`（`globals.css` 第 7 行 `@import` 进来）加 `.joinbar` 一组，左缘 3px `--accent` 竖线；截止态换 `--ink3`。600px 以下竖排，两个按钮 `flex:1` 各占一半。
- **命题页两个入口都带上 id**：hero 的「我也要交」（截止时仍渲染「本期已截止」span）和下方上传卡片的「选择素材开拍」都改成 `href={topic?.id ? `/upload?topic=${encodeURIComponent(topic.id)}` : "/upload"}`，取不到 id 时退回裸 `/upload`。
- **看完别人的片子能回访这一期**：`app/watch/[id]/page.tsx` 的 schema import 加 `topics`，`promptRef` 旁边加 `topicRef`，正文里插一段 `data-topic-ref`「这条片参加命题「<title>」—— 点开看这一期的同题墙，也能直接交一条自己的」。
- **验收**：`scripts/check-topic-join.mjs`（**27 项**，约 2 分钟，**不需要 worker**，末尾自动清掉自己造的命题与作品）。四层：①–⑤ 详情接口 —— 能开现役那期、标题与库一致、三条约束对、`closed=false`、不存在回 404；⑥–⑦ 命题页 HTML 里 `href="/upload?topic=<id>"` 出现 ≥2 处；⑧–⑯ 真浏览器 —— 条出现且 id 对、写着标题、三个 chip 与接口一致、「不参加了」在、点了条收起且 URL 变回 `/upload`、切「仅自己可见」出现「私密作品不进专题墙」；⑮–⑯ 手机 390 不横溢、两个按钮都在；⑰–㉑ 投稿 —— `topicJoined:true`、库 `topic_id` 写上、`topic_rank` 仍空、播放页 `data-topic-ref` 含标题、`events.meta.topic='1'`；㉒–㉗ 容错 —— 不带 topicId 正常、私密不挂、截止的不挂、`status=closed` 的不挂、借一个不存在的 id 当没参加且片子照交。截图 `design\v94-join-desk.png`、`v94-join-private.png`（桌面 1270×980）、`v94-join-mobile.png`（390×1500）。
- 踩坑：① **验收造的命题会污染专题目录** —— 「已截止的一期」`status='open'`、`deadline` 在过去，专题页 `getDirectory` 只筛 `status='open'`，于是它会一直挂在「热门专题」里（第一版截图右侧就多了一行假命题）。脚本末尾必须删，标题统一用 `v94 %（%` 前缀一次删净，测试作品跟着删（`clips` / `render_jobs` 都是 `onDelete: cascade`）。② 截图时机在造命题**之前**，所以「清库 + 重跑」就能得到干净图，不用改截图逻辑。③ `delete` 的 psql 输出是 `DELETE 4`，别拿它当条数打印。
- 留白：① 命题期里的**手排位**（`featured_rank`）运营手动顶，v94 只写 `topic_id`；② `/upload/post`（图集 / 文字）**还没接命题**—— 规则里写了「1080×1920 竖屏」，倾向只收视频，但这条路要不要开还没拍板；③ 作者自挂专题在需求里原本是「管理员挂」（`/api/admin/topic-work`），v94 等于放开了作者自己挂 —— 是否给 admin 的挂载面板加一句「已在这一期」提示，待定；④ 钩子卡目前只把人送到命题页，没有「点卡片直接进创作台」的更快落点。

### 三·六十七、图文也能交命题，顺手补掉「存在即挂」的洞（v95）

- **为什么做**：v94 把视频那条链接通了，但 `/upload/post`（图集 / 文字）还是断的 —— 交上去的图集和这一期毫无关系。查接口时又撞出一个**真 bug**：`POST /api/posts` 的 `topicId` 从 v62 起只查「库里有没有这个 id」，于是 **能挂到已截止 / 已下线的期上，私密作品也照挂**（专题墙只列公开作品，挂上去等于挂了个空名字）。
- **口径定死（这条别再改回去）**：命题是按**镜头**出的（「一个镜头讲清一次犹豫」），图集是一组定格、文字是一段字 —— **能参加，但不参与镜头数 / 时长 / 画幅这三条约束**。所以图文那条「正在参加」里**不摆三个 chip**，改成一句话：「图集不参与镜头数、时长、画幅那几条约束 —— 这一期问的是「怎么用一镜讲犹豫」，你这一组 / 这一段怎么理解它，同题的人看得到」。
- **服务端统一到一套门槛**：`app/api/posts/route.ts` 把那段手写的「查一下 id 在不在」换成 `resolveTopicForSubmit(body.topicId, visibility)`（就是 v94 给视频写的那只）—— 命题真存在 + 未截止未下线 + 作品公开，任一不满足返回 `null`，**不拦发布**。埋点 `video_submit` 的 `meta` 加 `topic`，响应加 `topicJoined`，与视频接口完全同口径。
- **图文创作台**：`app/upload/post/page.tsx` 加 `JoinTopic` 类型 + `joinTopic` / `joinError` 两个 state，`useEffect` 读 `?topic=` 取命题（取不到降级成 `.draftbar[data-join-error]`「这期命题找不到了，照常发作品就行」），条挂在 fieldset 之前的 `[data-join-topic][data-join-kind="post"]`；`leaveTopic()` 收起条并把 `?topic=` 从 URL 抹掉。**「视频」tab 也带着这一期**（`/upload?topic=<id>`）—— 不然从命题页进来点一下 tab，参加就断了。
- **专题页给了图文入口**：上传卡片多两颗按钮 `data-post-join="gallery"`「交一组图」/ `data-post-join="text"`「交一段字」，都带 `?kind=…&topic=<id>`（手机 390 四个按钮换行，不横溢）；上面那句 small 也补了「没有成片也能交：一组图、一段字同样算参加这一期」。
- **同题墙认得图文**：`getWall` 的 select 加 `kind`，卡片右侧那一格按 kind 换（视频仍写时长，图集写「图集」、文字写「文字」，**不再给图文写 `0:00`**）；没有封面的文字作品占位从「渲染中」改成「文字作品」（走进 `ph` 分支的只可能是没配封面的文字，图集必有首图当封面）。`components/topic-track.tsx` 的 `TopicWorkLink` 多一个 `kind?` prop，透传 `data-kind` 并把 `kind` 一起写进 `topic_open_video` 的 `meta`（看板按 kind 拆得开）。
- **验收**：`scripts/check-topic-join-post.mjs`（**26 项**，约 1 分半，不造视频、不需 worker，末尾自清）。五段：① 真浏览器 8 项 —— 条在且 id 对、写着标题、**三 chip 为 0**、文案含「不参与镜头数」、「回看这一期 / 不参加了」都在、「视频」tab 仍带 `?topic=`、点了收起且 URL 只剩 `?kind=gallery`；② 手机 390 两项（不横溢、两按钮在）；③ 交图集 / 交文字各 2 项（`topicJoined:true`、库里 `topic_id` 写上、`topic_rank` 留空）+ 埋点 `meta.topic=1`；④ 四种挂不上（私密 / 已截止 / 已下线 / 不存在的 id）都照发不挂；⑤ 墙与入口 7 项（图集能在墙上、`data-kind="gallery"`、右侧写「图集」不写 `0:00`、文字 `data-kind="text"`、无封面不显示「渲染中」、专题页两颗图文按钮且都带这一期）。截图 `design\v95-join-post-desk.png`（1270×1256）、`v95-join-post-mobile.png`（390×1318）。
- 踩坑：① **`data-kind` 写成了 JSX 属性而组件 prop 名是 `kind`** —— `<TopicWorkLink data-kind={v.kind}>` 时值根本不进组件，HTML 里也就没有这个属性，断言只能看到空字符串；组件 prop 必须叫 `kind`，由它自己 `data-kind={kind}` 透传。② 断言「这张卡是什么」**不能用固定宽度窗口截** —— 上一张卡的 media 会混进来（`渲染中` 就是这么假失败的），要从最近的 `class="wcard"` 切到标题后 900 字符，只看这一张自己的 HTML。
- 留白：① 墙上的「只看三镜以内」筛选按 `videos.shot_plan` 的镜数算，图文没有分镜稿 → **开这个筛选时图文会全部消失**（合理，但页面上没解释）；② 图文不跑 AI 结构诊断（诊断只看成片，本来就只针对视频）；③ 文字作品仍只能配 1 张封面（v62 口径），想一组图 + 一段字得发两条；④ 命题期里的「手排位 / 批量改挂」运营面板仍只列视频（`/api/admin/topic-work` 用同一张表，能挂上但面板没按 kind 标出来）。

## 四、验证方式

```powershell
.\scripts\e2e-smoke.ps1        # 片段回填 + 服务端拼接端到端验收（16 项断言：总时长/裁剪/归一化/音轨/Range/播放页）
pnpm exec node scripts\check-diagnosis.mjs  # AI 结构化反馈 v1 输出格式对照（24 项：四段输出 + 镜长曲线 + checks + plan）
pnpm exec node scripts\check-dispose.mjs   # 用户处置：禁言只掐互动、封禁拦登录+踢会话+作品转 private、解封、audit_logs + 人审队列下架/恢复（31 项）
pnpm exec node scripts\check-frame.mjs     # 播放器自适应画幅：横屏素材出 1920×1080 / 竖屏出 1080×1920，桌面与手机视口量播放器宽高比（20 项，会现造素材，1–3 分钟）
pnpm exec node scripts\check-video-cover.mjs # 封面默认横屏：默认抽帧/指定秒数/自定义封面图都出 1280×720，图片上传拒非图片与超限，卡片封面位 16:9（18 项，会现造素材，2–4 分钟）
pnpm exec node scripts\check-feed.mjs       # 刷片流：时间倒序/偏移分页/双击点赞幂等/评论半屏/分享链接/滑一屏吸一屏，桌面与手机两视口（35 项）
pnpm exec node scripts\check-discover.mjs   # 动态流：推荐排序可复算/剔除自己与已关注/关注后从推荐撤下并进关注 tab，桌面与手机两视口（18 项）
pnpm exec node scripts\check-posts.mjs      # 图文作品：图集 2–12 张按序入库、文字 40–5000 字、越权拦得住；作品页换画法、刷片流与发现流都收得到，桌面与手机两视口（25 项）
pnpm exec node scripts\check-reports.mjs    # 我的举报：举报能查、重复只记一次、按人隔离；审核下架/判不违规后状态跟着变，桌面与手机两视口（21 项）
pnpm exec node scripts\check-dashboard.mjs  # 数据看板：DAU 按北京时间切天去重、专题页→点作品→互评 三级人数漏斗可复算，桌面与手机两视口（16 项）
pnpm exec node scripts\check-topic-funnel.mjs # 单专题转化：每期打开/点开/点开后互评按人去重求交集、未挂专题不丢、按打开人数排、行可展开看每条作品带进几个人、在架作品数、作品名可点去 /watch、就地下架与恢复（含 audit_logs）、下架与移出本期都要两步确认、移出只解绑 topic_id 且作品仍 public、改挂下拉可把作品换到别的期（含已下线的期并标注）、可批量勾选一次移出/改挂/下架（一串发 moderate、一条请求走 topic-work、审计逐条写）、首日上线当天带进来的人数与之后分开算（窗口盖不到首日显示 —）、近 7 天每天打开/点开/互评三条柱看首日之后怎么衰减、作品可「提到第 1」把带得动人的顶到专题墙最前并同步到 /topic（同期其余让位、可取消手排）、手机表格自己横向滚（50 项）
pnpm exec node scripts\check-topic-filter.mjs # 专题页同题墙筛选：最新/最多互评/推荐位/只看三镜以内是真链接与真排序，两维可叠加，手排位压过筛选，桌面与手机两视口（10 项）
pnpm exec node scripts\check-topic-page.mjs   # 专题页同题墙翻页 + 记住排序：一页 24 条不再截断、第 2 页拿到第 25–30 条、翻页与筛选叠加、页码越界给人话、URL 没写 sort 时沿用上次选的（11 项，会现造 30 条作品）
pnpm exec node scripts\check-watches.mjs      # 观看历史：只在作品页记（匿名不记、私密不记）、同一条只留一行并累加次数、列表倒序 + 打不开的标出来、移出与清空都两步、桌面与手机两视口（21 项）
pnpm exec node scripts\check-mutes.mjs        # 不感兴趣：划掉的在刷片流与推荐里都不再出现、作品本身不动、恢复立刻回流、两步恢复、刷片流按钮在屏内，桌面与手机两视口（23 项）
pnpm exec node scripts\check-deep.mjs         # M4 深度诊断（会员）：免费 402/旁人 403、逐镜三项判定与一条改法、跟上一次按位置逐镜对齐、200 字计划、报告页可打印（print 媒体下左栏/顶栏/页脚全收掉）、额度用满 31 次 402，桌面与手机两视口（30 项，会现造素材，2–3 分钟）
pnpm exec node scripts\check-deep-history.mjs # 深度诊断记录页 + 报告版本切换：一条片一组、组内新版在前、每版可 ?d= 直达那份报告、只作者能翻版本、旁人只看最新、跨片伪造 ?d= 不认、打印时版本条收掉，桌面与手机两视口（25 项，会现造 2 条素材片，3–4 分钟）
pnpm exec node scripts\check-orders.mjs # 会员订单链路：下单 ¥29/¥268、同档幂等、提交凭证不抬会员、过期算出来、取消/驳回、续费不吞天数、只有 admin 能确认到账、到期页面回落免费版（30 项，不需素材，30 秒）
.\scripts\e2e-social.ps1       # 双用户互评：得分/水评/重复评/评自己/越权/积分不足/兑换/首页推荐位/删评论回退
pnpm exec node scripts\check-tos.mjs  # 对象存储直传：签发/上传/入库/302 播放/中转兜底（32 项）
pnpm exec node scripts\check-tos-output.mjs  # 成片/切片/封面搬 TOS：出片即进桶+本地清空、302+Range、三档 HLS、存量搬迁脚本幂等、成本口径、竖屏/横屏画幅（27 项，现造 5 段素材，约 3 分钟）
pnpm exec node scripts\check-storage-audit.mjs  # 存储对账：桶 vs 库三档判据、缺件三分账、孤儿清理脚本、补漏搬迁、后台卡片与手机视口（26 项，不需素材，约 1 分钟）
pnpm exec node scripts\check-local-prune.mjs  # 本机工作盘回收：三档判据、三道安全闸、只删已在桶里那批、孤儿与临时目录、卡片本机盘一行、在架作品照常播（22 项，不需素材，约 1 分钟）
pnpm exec node scripts\check-missing-resolve.mjs # 缺件清账：可清账/不许清两档判据、--delete 三重复核、被引用的一条不动、桶对象不变、卡片提示（16 项，不需素材，约 1 分钟）
pnpm exec node scripts\check-missing-push.mjs    # 一键补推：四道闸、点按钮真推、体积与 content-type 校验、幂等、只增不删、补完缺件归 0、按钮消失（16 项，造 2 个小文件，约 1 分钟）
pnpm exec node scripts\check-heal-missing.mjs    # 在架缺件巡检：两档判据、dry 不动库、--push 救回仍 public、--unpublish 转私密+通知作者+审计、重复跑幂等、消息页渲染成「作品已转为私密」（18 项，造 1 个本地文件 + 1 个彻底丢的，约 2–3 分钟）
pnpm exec node scripts\check-prompts.mjs        # 提示词套餐：发布/白名单/私密 404、套用计数、收藏 toggle、最有用排序、样片只认已发布公开、匿名可套用、一键套用真带 fromPrompt 进创作台、作者改/撤（真删 vs 只转私密）、按写法/画幅/关键词筛与搜索、我收藏的套餐页、手机单列（54 项，不造素材，约 3 分半）
pnpm exec node scripts\check-term-diagrams.mjs  # 术语示意图：20 个词各一张内联 SVG、零位图请求、无硬编码色值（换皮肤跟着变）、词典卡左图右文（手机竖排）、正文浮层点得开且带图不出屏、Esc 收得起（26 项，不碰数据库、不造素材，约 1 分半）
pnpm exec node scripts\check-hook-metrics.mjs # 学习钩子卡埋点 + 看板点击率：匿名能记曝光/点击、白名单挡脏名字、一半进视口才算曝光、同一张卡一屏只记一次、点卡不拦导航、看板三张卡数值 = 库里现算（按次数不按人数）、非管理员 404、手机 390 不断行（26 项，会造 2 账号，约 1 分半）
pnpm exec node scripts\check-topic-join.mjs   # 带着命题进创作台 + 交片即挂：命题详情接口只吐展示值（不吐 rules/createdBy）、命题页两个入口都带 ?topic=、条上三 chip 与接口一致、能退出且 URL 干净、私密/截止/下线三态都不挂但片子照交、库里 topic_id 写上且 topic_rank 留空、播放页回显、埋点 meta.topic、手机 390 竖排（27 项，不造素材、不需 worker，约 2 分钟，末尾自清）
pnpm exec node scripts\check-topic-join-post.mjs # 图文也能交命题：图文创作台的条不摆视频那三 chip（改一句话说清）、视频 tab 不丢命题、退出后 URL 只剩 kind、图集与文字都写 topic_id 且 topic_rank 留空、私密/截止/下线/不存在四种都照发不挂、同题墙按 kind 标「图集 / 文字」且不给图文写 0:00、无封面文字不再显示「渲染中」、专题页两颗图文入口（26 项，不造视频、不需 worker，约 1 分半，末尾自清）
pnpm exec node scripts\check-discover-hooks.mjs # 负反馈进排序 + 学习钩子卡：「不感兴趣」按作者 0.8 / 同类型 0.4 降权并重排（位次真的翻转、?ignoreMutes=1 能复原）、每 6 条插一张卡且学习/命题交替、点知识卡进 /learn、点命题卡进 /topic?t=、手机竖排（34 项，会造 4 账号 + 4 条文字作品，约 2 分钟）
pnpm exec node scripts\check-upload-direct.mjs  # 创作台真·浏览器直传：塞文件进 input，等 ready，验 302（11 项）
pnpm exec node scripts\check-theme.mjs  # 外观皮肤整站换色 + 会员锁 + 封面版式 8 种 + 手机底部 Tab「我的」+ 创作台草稿 + 一键开拍 + 草稿角标 + 术语浮层（110 项，出 design\v47-*.png … v55-*.png）
pwsh -File scripts\rebuild.ps1 # 停 web → next build → 重启（构建日志 logs\build.log）
pnpm -r typecheck              # 全仓类型检查
pnpm --filter @repo/worker exec tsx src/dev/smoke-concat.ts   # 拼接链路单测式冒烟
pnpm --filter @repo/worker exec tsx src/dev/smoke-diagnose.ts # 诊断规则冒烟（造 4 段片验 11 条规则）
pnpm --filter @repo/worker exec tsx src/dev/analyze-backfill.ts # 给历史成片补跑浅诊断
pnpm --filter @repo/worker exec tsx src/dev/refresh-covers.ts   # 把历史成片封面按 v59 口径（16:9 1280×720）重抽；--dry 只列清单、--at 3 换抽帧秒数、带 videoId 只刷一条
pnpm --filter @repo/worker exec tsx src/dev/demo-diff.ts      # 造两版演示片，验证"这一版比上一版 + 下一步改什么"
D:\WORK\doubaorj\node\node.exe scripts\shot-mobile.mjs <url> <out.png> 390 844  # 手机尺寸截图（真视口）
D:\WORK\doubaorj\node\node.exe scripts\shot-mobile.mjs <url> <out.png> 1280 1100 ".shotlist" -170  # 滚到某个元素再截（第 7 个参数是额外的竖向偏移）
# 需要登录态才出现的区块（比如"重新诊断"按钮）：先登录取 cookie 再塞给截图脚本
$env:SHOT_COOKIE = "dy_session=<登录后拿到的值>"
```

最近一次实测结果：`POST /api/videos` 提交 3s + 1.5s 两段 → worker 出片 4.52s / 1080×1920 →
`GET /api/media/<output>` 带 `Range: bytes=0-1023` 返回 **206** 且 `Content-Range: bytes 0-1023/3077561`；
首页信息流与 `/watch/[id]` 均 200；原型改版后 `next build` 18 条路由全部通过，`/`、`/topic`、`/reels`、`/watch/[id]`、`/login`、`/upload` 全部 200；加上 L1 知识卡与术语词典后 `next build` 21 条路由通过（`/learn/[slug]` 5 条静态预渲染）。

`e2e-social.ps1` 最近一次全绿（7 步）：A 发 3 条成片 → B 各评一条长评，+1/+1/+1 累计 3 分 →
水评 `+0（少于 10 个字不计积分）`、同片二次长评 `+0（同一条片子只计一次分）`、评自己 `+0（评论自己的作品不计积分）` →
B 推荐 A 的片被 403、A 用 0 分兑换被 400 → B 发自己的片、花 3 分兑换成功（剩余 0 分，有效期内重复兑换被拒）→
首页出现「互评推荐」且含该片 → 详情页互评区渲染正常 → 删一条评论后 `comment_count` 4 → 3。

## 五、为什么没有 Docker，以后怎么装

本机实测四个阻塞：

1. **CPU 虚拟化没开**：`VirtualizationFirmwareEnabled=False`、`HypervisorPresent=False`，WSL2/Hyper-V 后端都依赖 Intel VT-x。
2. **系统版本太旧**：Windows 10 **build 19042（20H2）**，Docker Desktop 要求 **22H2 / build 19045** 以上；Windows Update 里只推 20H2 的 KB5013942，升 22H2 需手动装启用包 **KB5015684** 或挂 ISO。
3. **WSL 未安装**，需管理员 + 重启。
4. `desktop.docker.com` SSL 握手失败，安装包只能走镜像。

要装的话按顺序：BIOS 开 `Intel Virtualization Technology` → 升 22H2 → 管理员 `wsl --install` 并重启 →
走镜像装 Docker Desktop（安装目录指到 `D:\WORK\doubaorj\docker`）→ `docker compose up -d`。
装好后把队列从 `render_jobs` 换成 Redis + BullMQ 只需要改 `apps/worker/src/queue.ts`，业务代码不动。

## 六、已知小坑

- 构建/开发时 `@next/swc-win32-x64-msvc` 加载失败（DLL 初始化失败），Next 回落 WASM，能跑但首次编译偏慢。装一次 **VC++ 2015-2022 x64 运行库** 通常能修好。
- 别在 `next dev` / `next start` 运行时执行 `next build`，`.next` 目录会被抢占导致构建长时间卡住；构建前先停掉 web 进程（见上面命令），构建完再起。
- `ffprobe` 对部分 mp4 的 `rotate` 元数据返回 0（存成矩阵旋转），拼接靠 `scale+pad` 兜底，真机素材仍需再验。
- 中文写库时 psql 控制台默认 GBK 会报 `invalid byte sequence`，用 `PGCLIENTENCODING=UTF8` 或 `-f 文件`。
- **会话 cookie 的 `Secure` 标志**：之前按 `NODE_ENV === "production"` 置 `Secure`，导致生产模式在 `http://localhost` 下浏览器（和脚本）都不回传 cookie，所有接口报"请先登录"。现在改成看 `NEXT_PUBLIC_APP_URL` 是否 `https://` 开头——本机 http 不加、上线 https 自动加。
- PowerShell 变量名别用 `$home`：`$HOME` 是只读变量，赋值直接报 `Cannot overwrite variable HOME`（脚本里已改 `$homeHtml`）。
- worker 别重复起：`pnpm --filter @repo/worker start` 起两次会有两条轮询链（`SKIP LOCKED` 保证不会抢同一任务，但白占内存）。排查用 `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | ? { $_.CommandLine -match 'src/index.ts' }`。
- `psql` 不给 `PGPASSWORD` 会停在交互式密码提示，用时先 `$env:PGPASSWORD="postgres"`。
