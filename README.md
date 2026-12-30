# 预测系统（复盘工具）

对**已采集数据**做历史统计、概率分析、趋势追踪与统计性推测的复盘工具。推测基于已发生样本，若目标过程为公平独立随机，历史规律无法提高未来命中率。

包含：结果判定、四项概率、区间统计、实时趋势图、六算法并行推测与预测准确率、关注模式、历史高频模式挖掘、主题设置、历史明细与导出。首页为「屏幕采集（选区/开始/停止 + 问号使用说明）+ 出现概率（含下一期推测）+ 采集引擎 + 实时趋势（页面最下面）」。

## 一、运行

本项目是纯静态 Web 应用，无需构建。用任意静态服务器打开即可（Service Worker 需 http(s) 协议）：

```bash
# 方式 1：Python
python -m http.server 3000
# 方式 2：Node（需联网安装 serve）
npm start
```

浏览器访问 `http://localhost:3000` 。支持 PWA：菜单中「添加到主屏幕 / 安装应用」后可像原生 App 一样全屏启动。

## 二、数据来源（重要）

Web 环境**无法真实读取屏幕内容或绕过目标应用的 FLAG_SECURE 安全限制**，也不应这样做。正式版本走**原生屏幕采集**（系统级双选区 + 离线 OCR）；「设置 → 数据源 / 接入方式」模块已在界面中隐藏（DOM 保留，供历史数据与兼容逻辑使用）。下列三种方式是早期原型保留的接入能力，普通用户无需配置：

1. **内置模拟数据**：每 N 秒生成一期数据，用于演示与测试。
2. **手动录入**：输入红蓝数值后点「录入这一期」。
3. **自有软件数据接口**：填入你的软件提供的 HTTP 接口地址，格式：

   ```json
   { "issue": "期号", "time": 1700000000000, "red": 6, "blue": 3 }
   ```
   `red`/`blue` 为 0–9 整数，`issue`/`time` 可选。应用按设定周期 GET 轮询；读取失败会记为异常并提示，不会强行录入。

**接入真实自有软件的正确做法**：在你自己开发的软件里加一个只读数据接口（或写本地日志/文件），让本应用读取该接口，而不是抓屏。这样稳定、合规，也不受安全限制影响。

本版仅保留屏幕采集模式（已移除摄像头识别），数据统一经模拟、手动或自有接口三种通道进入同一套统计逻辑。

## 二·补：系统级选区采集 + 变化检测 + 内置离线识别（核心）

控制条「开始」前面的「**选区**」按钮，框选的是**本软件之外、另一 App 屏幕上的真实数字**——不是本软件内部的模拟画面。

**两种运行环境**：

- **Android App（真机，完整能力）**：点「选区」→ 首次请求系统屏幕采集授权（MediaProjection，用户手动确认）→ 抓取当前整屏真实帧 → 进入全屏选区界面，画面就是你此时看到的另一个 App → **在同一次抓帧里框两个框：左框（蓝）、右框（红）**，可拖四角微调，点「重选蓝框/重选红框」切换正在编辑的框 → 点「确认两个选区」。之后点「开始」，由**前台服务**按周期持续抓帧识别，切到被采集的 App 也不会中断。
- **浏览器（演示降级）**：Web 环境无法读取其他 App 屏幕，点「选区」进入的是内置模拟帧上的演示选区，用于预览交互与链路；识别走 mock。

**核心链路**（每周期，默认 10 秒一帧，可在「设置 → 选区采集与识别」调整）：

> 系统选区界面可选第三个框（黄框「期号框」），框住目标软件屏幕上显示的期号文字（如「第 1201 期」）。不框则沿用原来的蓝/红两框。抓帧每帧都会识别并写入，不再按画面无变化或同号重复跳过；期号未读出时也直接写入，不再回退视觉判定，也不推断漏采期数。

1. MediaProjection 抓取一帧**真实屏幕** → 按归一化选区分别裁剪（蓝框、红框，以及可选的期号框）。
2. **先读期号**（启用期号框时）：对期号选区做多预处理变体（原图 / 灰度拉伸 / 二值化放大 1.8 / 放大 1.6）的 ML Kit 文本读取，`IssueGate.parseIssueNumber` 取最长数字段作为期号；ML Kit 无结果时用 Tesseract 单行数字兜底；多路结果做多数票一致性判断，互相矛盾则判为读不出。
3. **期号判定**（`IssueGate` / `js/issue-tracker.js` 同源规则）：
   - 每帧识别成功即 **保存**（期号相同、红蓝数字相同也照常写入）；
   - 期号未读出 → 直接 **保存**（不带期号）；
   - 期号与上一期相同但红蓝数字不一致、期号区画面指纹未变但期号识读结果变化、期号回退、期号跳变超过上限 → **需复核**，本帧不写入。
4. **每帧都识别**：蓝、红两个选区各自识别一个数字，不再用变化检测短路跳过。
5. **只有蓝、红两边都拿到有效数字**才写入一条带时间戳的记录；任一边失败就不写，避免半条错数据污染历史。
6. 抓帧实拍在界面上按 **期号 / 蓝 / 红** 同一行三列并排显示，每期更新，便于核对框选位置与清晰度（未启用期号选区时蓝 / 红两格均分整行）。

**原生实现文件**（`android/app/src/main/java/com/example/datamonitor/`）：

| 文件 | 职责 |
| --- | --- |
| `ScreenCapturePlugin.java` | JS ↔ 原生桥：`requestPermission` / `selectRegion` / `startCapture` / `stopCapture`，事件回传 |
| `RegionSelectActivity.java` | 全屏选区界面：显示真实屏幕帧、拖拽框选、四角微调、归一化坐标；`EXTRA_INITIAL_RECT` 把上次的蓝/红框还原成默认框 |
| `CaptureService.java` | Android 14 前台服务（`mediaProjection` 类型）：后台持续抓帧，切 App 不中断 |
| `ScreenCaptureManager.java` | 核心：MediaProjection/ImageReader 抓帧、裁剪、dHash/像素差变化检测、内置 Tesseract 离线识别、基准管理 |

**数字识别（内置离线 OCR，真机无需任何配置）**：

- 真机 App 已把 **Tesseract OCR 引擎**（`app/libs/tesseract4android-4.7.0.aar`）与**英文/数字训练数据**（`app/src/main/assets/tessdata/eng.traineddata`，4MB）打包进安装包。首次启动自动把训练数据复制到应用私有目录，之后完全离线运行。
- 识别规则（多路预处理 + 双引擎投票）：
  - **第一层 · 预处理**：灰度化 + 局部自适应阈值二值化（积分图算邻域均值、极性自动判定、阈值自适应），输出白底黑字，消除蓝底/红底/高光的亮度波动，只留数字轮廓。
  - **第二层 · 多路辨识**：同一帧四路各读一次——①二值化 ②灰度拉伸 ③二值化并放大 2.2 倍 ④原始彩色（补采用）；**两票相同即采纳**，**只有一次成功就采纳那一次**，全失败或互相矛盾才补采第四路。
  - **第三层 · 单字直读**（v7.8，红 0 的根治）：选区里往往是「0点」「8点」，整块送 OCR 时「点」的四点底被读成 4、卜字头被读成 1，同一帧既出现 0 又出现 4，投票平票就整期判「需复核」。现在先做连通域分析，把横向重叠的碎片合成一个字、剔除贴边的大块背景，再挑「最像数字」的那个字（数字在「点」左边），单独裁出来放大、四周留白后交给 OCR——图里只剩一个字，歧义从源头消失。
  - **第四层 · 双引擎兜底**：仍然判不出来时，把同样的图再交给 **Tesseract**（带 `tessedit_char_whitelist=0123456789`）投票；两个引擎票数打平（如都读到 4 与 0 各一票）不硬猜。
  - **第五层 · 字形校验**：OCR 全灭或与结构矛盾时，用几何结构定案——`0` 是「一个居中的闭合环」（环面积占比 ≥14%、环心在正中），`4` 一个环都没有，`8` 是两个环，`6`/`9` 的环分别偏上/偏下。实测真机截图：`0` 单环占比 0.30~0.36、环心 0.48~0.49（置信度 86），`8` 双环（置信度 72），紧框/松框、带人物头像都稳定。
  - **零（0）专项**：ML Kit 拉丁模型会把空心「0」读成字母 O / Ø，或与旁边「点」粘成一个元素；旧规则要求「元素里全是数字」，于是「O点」整条被丢掉。现已支持全角数字 `０-９` 与 `O o Ø ø Θ θ Q Ф ф` 等形近字符映射，并允许元素里仅有 1 个数字等价字符、其余是中文/标点时也采纳（`S8` 这类混排仍拒绝）；取字的最小高度也改成「相对本帧最大字高的 55%」，不再因为选区比数字大就把数字自己滤掉。
  - **裁剪策略**：抓帧预览严格等于用户框选大小（零外扩）；变化检测用窄裁剪（左右 5%、上下 35%）；OCR 内部用宽裁剪（左右 10%、上下 85%）保证字形完整——宽裁剪只是给 OCR 的上下文，不会让界面预览变大。
  - **保存条件**：蓝、红两个选区在**同一帧**都判出数字，才写入一条带时间戳的记录；任一边失败、无变化或沿用旧值的情况都不写。
- 无需电脑、无需联网、无需配置服务地址，永久免费、数据不出手机。
- 浏览器演示环境走 mock 演示识别（Web 无法加载原生 OCR）。

> 旧的 `ocr-service/`（PP-OCRv8 HTTP 服务）保留作为可选的桌面/局域网识别方案参考，但真机 App 已不依赖它。

> 合规说明：屏幕采集依赖用户在系统弹窗中**显式授权**，受系统保护（FLAG_SECURE）的窗口本身会呈现黑色，本工具**不绕过**任何安全机制、不含 hook/root 抓屏。仅用于对你有权获取的数据做统计与复盘，不做任何下一期预测。

## 三、功能对照

- **实时屏幕数据展示**：上半屏显示一排「屏幕实时数据」——从目标软件屏幕读取到的最新一期数值（左蓝右红，带期号与时间），仅作数据记录展示。
- **结果判定**：红大（红>蓝）、蓝大（蓝>红）、和局（相等）、终极6（红=6 且蓝<红，单独标记优先）。
- **概率统计**：四项概率 = 该类型次数 ÷ 样本数；支持全部 / 最近 20、50、100 期 / 今日。
- **趋势图**：格子缩小至 30px，一屏可见更多期结果；网格铺满整个画布，无结果的空位也保留浅白格子；竖向最多 6 格，连续同类向下叠加，超出向右延伸；**和局不单独占格**，只在当前最后一个结果圈上横穿一条绿色横线，连续出现和则同一圈上叠多条横线（等间距、互不重合），和局也不打断同类连续判定；终极6 为金圈内金色「6」；最新结果自动滚动可见。
- **关注模式**：三位数字码，前两位为前两期各自「至少出现的数值」，末位为历史统计中该模式之后出现过的数值。如 `996` 用于回溯「前两期每期红蓝至少有一个 9 时，历史上一期出现过 6」。多条英文逗号分隔，仅作复盘标注。
- **历史高频模式挖掘**：从已发生序列「前两期特征组合 → 随后一期实际数值」归纳模式码，达频次门槛收录；支持手动刷新与每 30 分 / 1 小时 / 2 小时自动刷新，后台静默执行。是对历史数据的回顾归纳，不预测未来。
- **下一期统计推测（v6.2）**：见下方「六算法并行分析」一节；每期把概率更大的一方与下一期真实结果比对，命中即计入准确率，记录逐期命中历史。
- **说明**：推测只是对历史样本的统计归纳，不构成决策建议；公平独立随机过程下任何历史规律都不提高命中率。
- **主题**：浅色 / 深色 / 跟随系统 / 赛博 / 液态玻璃（香槟暖玻璃）；主色调红/蓝/紫/青，设置自动保存。
- **历史明细**：按期号列出红蓝值、判定结果、来源、异常状态；支持备份导出、当天导出、**按多个日期导出**（离散日期多选或日期区间，JSON / CSV）、导入与清空。
- **错漏提醒**：识别失败/画面模糊的期次标记为异常并在提示与历史中体现，不计入判定。
- **操作日志**：采集开始/停止、规律刷新均记录时间，可在设置页查看。
- **界面**：已去掉悬浮窗、「上一期」、摄像头模式、历史高频数值、下一期理论概率分布；点击「开始」后主界面保持正常显示，可随时点「停止」。

## 三·补：六算法并行分析与下一期推测（v6.2）

`js/predict.js` 实现完整链路：**数据清洗与序列整理 → 六算法并行分析 → 规律评分与综合概率 → 下一期推测（推测方向/概率/高频数字/规律强度）→ 命中校验**。

1. **数据清洗**：异常期、缺失与越界数值一律剔除，仅保留有效红蓝（0~9）与结果类别。
2. **六算法并行**（各自输出四类分布与自身样本量/强度）：
   - **N-gram**：3→2→1 阶结果序列，优先用历史中重复出现的前缀续接结果，不足时回退近 20 期频率。
   - **马尔可夫**：一阶与二阶状态转移矩阵（拉普拉斯平滑），按 45%/55% 加权。
   - **序列挖掘**：前两期红蓝数值精确组合 → 下一期结果，退化到上一期组合、近 25 期。
   - **贝叶斯**：以前两期结果为特征、本期结果为类别的朴素贝叶斯后验。
   - **LSTM**：纯前端轻量实现（输入 one-hot 4 维、隐层 6、截断 BPTT、固定种子），用最近 80 个转移样本训练 16 轮后输出 softmax。
   - **滑动窗口**：10/20/50 期频率，近端指数加权，小窗口权重更高。
3. **规律评分**：每种算法权重 = (0.30 + 0.70×样本量归一) × (0.35 + 0.65×分布集中度)；加权求和得综合概率。规律强度 = 55%×综合集中度 + 45%×六算法首位一致度。
4. **红蓝两侧概率**：终极6按业务定义归入红大；比较红/蓝两侧概率，取大者为本期推测方向。
5. **命中校验与准确率**：每期登记「对哪一期」的推测。新一期到达后，用真实结果核对推测方向是否命中；命中显示红色、未命中显示绿色。**和局显示绿色「和」，不参与准确率计算**（不计入分母、不改变预测方向，验证顺延到下一期），异常期不计入。命中数/总校验数即预测准确率，并保留最近 60 期逐期校验历史。
6. **数字序列模式（v6.4 第七路，v1.38 起需通过样本外验证）**：与规律页「996」口径一致，在每期红蓝数字并集上另挖三类模式——**隔期**（AA 后隔 1~2 期随机数字再出目标，如 9,9,0,6）、**连续**（3~4 期递增/递减，如 4→5→6→7）、**交替**（ABAB，如 4,5,4,5）；把最近命中的模式目标数字按「该数字出现时历史结果类别比例」折算成四类分布，作为一路独立信号加权进综合概率。

   **验证门槛（v1.38）**：这类启发式规则在有限样本里必然能找出「看着很准」的，直接加权等于把噪声当信号。因此 `Patterns.verify()` 会做逐期滚动回放（第 t 期只用 `[0, t)` 建规则再预测，最少 80 期起步），把样本外命中率与「模型倾向那一侧的历史实际占比」这一零假设基线做单侧二项检验；只有 **样本 ≥40 期 且 p<0.05 且高出基线 ≥1pp** 才判 `passed`，否则 `Predict.analyze` 不把这一路放进加权列表（权重归零），规律页显示「未通过验证」并压暗模式列表，首页方法明细标注该路已被剔除。

   **当前实测结论**：1200 期数据下样本外命中 44.9%、基线 51.1%（差 −6.2pp，p=1.00），**未通过，已被剔除**。构造有规律的数据（68% vs 50%，p=1.5e-14）可正常通过，证明门槛不是「永不通过」的死开关。

### 三·补二：基线 + 实测命中率（v1.38 起，v1.39 统一口径）

预测页每个百分数都是「算法给的权重」，它们本身不含任何关于准度的信息。为了让用户随时能核对「这套东西到底有没有跑赢瞎猜」，界面固定并排两个数字：**本系统样本外实测命中率** 与 **随机基线**。

- **实现**：`js/lanes.js` 提供 `Lanes.compute(records)`，对 6 路算法做逐期滚动回放（第 t 期只用 `[0, t)` 调 `Predict.analyze`，取各路首位类别换方向，与该期真实结果核对）。全量 1100 次 analyze 约 68 秒，手机上不可行，因此构建时用 `build-temp/gen-lane-baseline.js` 预置结果到 **`js/lane-baseline.js`**（勿手改），运行时只对预置末期之后的新增期做增量回放（每期约 1 次 analyze）。
- **基线口径**：红 542 / 蓝 543，两侧几乎等概率 → 零假设基线取 **50%**；另有「猜多数侧 50.0%」作对照。
- **判定**：单侧二项检验 + Wilson 95% 区间；只有 p<0.05 且命中率>50% 且样本 ≥100 期才算通过。
- **展示位置**：首页准确率卡（双栏 + 50% 刻度线 + 判定句）、六路逐条明细表、方法明细每张卡上的「实测 X%」、以及三块预测卡上方的统一口径声明。
- **实测结论（1200 期，样本外 997 期）**：综合 50.8%（区间 47.7–53.8%，p=0.317）对基线 50.0%；马尔可夫 51.6%、序列挖掘 51.0%、滑动窗口 50.9%、贝叶斯 50.8%、N-gram 50.0%、LSTM 49.8%。**置信区间全部覆盖 50%，六路无一通过显著性检验。** 按功效分析，要在现有 ~1000 期数据上测出 +8pp 优势需要 479 期以上、+5pp 需 1232 期，所以「存在明显规律」这一假设本身与数据不相容。
- **和局口径**：和局既不算红也不算蓝，**不计入有效期数、也不计入红侧**（v1.39 修正；此前把它计进分母同时计进红侧，会把「猜多数侧」虚抬到 54.3%）。

## 四、Android APK（已打包）

> **v1.94 已发布（2026-12-30，TOS）**。首页 / 历史 / 规律页滑到页面最底部时，右下角淡入一个小火箭按钮（48×48 热区、火箭本体约 11px 宽），点击后平滑回到顶部，同时从火箭尾部喷出 canvas 粒子火焰（火心 / 火舌 / 火星 / 烟四类精灵，additive 叠加）；回到顶部后火箭淡出，切换到「我的」等其它页不显示；尊重系统「减弱动态效果」，低端设备自动降粒子数与帧率。新增 `js/backtop.js`，`css/style.css` 增加 `#rocketTop` / `#rocketFire` 样式，`js/app.js` 视图切换时广播 `dm-view-change` 重新判定显隐；versionCode 194 / versionName 1.94，已覆盖 `mysoft/predict-update.zip` / `predict-update-arm64.zip` / `latest.json`，匿名下载哈希与签名校验通过（证书 `b587331f…`）。
>
> **v1.93 已发布（2026-12-30，TOS）**。规律页「关注模式」的长说明收进标题旁的问号气泡（沿用 `.help-q` + `.q-text` 机制），页面只留一行「三位数字码，多条用英文逗号分隔；详细规则点 ? 查看」，点 ? 弹出完整 206 字规则（含 996 示例与终极6 加权说明）；versionCode 193 / versionName 1.93，已覆盖 `mysoft/predict-update.zip` / `predict-update-arm64.zip` / `latest.json`，匿名下载哈希与签名校验通过（证书 `b587331f…`）。
>
> **v1.92 已发布（2026-12-30，TOS）**。隐藏「我的 → 采集健康」诊断模块（保留 DOM 节点与相关逻辑，不影响采集、备份与诊断运行）；同步线上 v1.91 的四选区启动校验，versionCode 192 / versionName 1.92。用原发布 keystore（证书 SHA-256 `b587331f…`）重签后覆盖 `mysoft/predict-update.zip` / `predict-update-arm64.zip` / `latest.json`，匿名下载哈希与签名均校验通过，老用户可覆盖升级。
>
> **v1.91 已发布**。点「开始」时改为必须已框选全部四个选区（蓝、红、期号、倒计时），缺哪个就提示还缺哪个并阻止启动采集。
>
> **v1.90 已发布**。① 切回 App 仍闪白：真机日志显示任务切换时系统加的启动窗口（`Splash Screen`）在 `windowBackground` 设为透明后回退成纯白 `ffffffff`（`makeSplashScreenContentView themeBGColor: ffffffff`），改为在启动主题里关闭启动预览窗口（`android:windowDisablePreview=true`），切回时不再画这张白底窗口，第一帧直接由 `MainActivity.onCreate` 写入的皮肤色窗口背景接管；② 后台排队的 `captureData` 消息回前台后按旧顺序补送会被 JS 重复处理（同一期入库两次、命中记录乱序），`handleCaptureData` 的去重从「只比上一个 `time`」改为「最近 200 个已处理 `time` 集合」。
>
> **v1.89 已发布**。用真机 logcat 定位到「悬浮窗两期后停更、切回 App 数据都在」的真正原因：**后台时 Capacitor 的 `notifyListeners`（WebView `WebMessageListener.postMessage`）会被渲染进程排队，直到切回前台才一次性送达**（日志里 `Notifying listeners for event captureData` 照常打印，但 JS 直到回前台才一次性处理 5 期；同期 native 看门狗的 `bridge.eval` 却能每 15 秒立刻让 JS 执行，证明 `evaluateJavascript` 在后台可靠）。修复：① `emitData` 除 `notifyListeners` 外再走 `bridge.eval` 直接调用页面 `window.__dmOnCaptureData(red,blue,time,issue)`，两条通道在 `js/native.js` 的 `handleCaptureData` 里按 `time` 去重，后台也能立刻入库并刷新悬浮窗；② **防回退**：`DesktopState.saveForecast` 在原生刚更新过更新的一期（`K_ISSUE_AT` 5 分钟内）时，不让迟到的 JS 推送把期号与前五期命中记录顶回旧值（消除「新一期闪一下又消失」）；③ 启动主题 `android:windowBackground` 也改透明——真机日志显示从悬浮窗切回 App 属于任务切换，系统启动窗口取的是 `windowBackground`（之前 `#f2f4f8`，深色皮肤下闪一帧浅色）。新增 `tests/v189-background-delivery.test.js`（11/11）。
>
> **v1.88 已发布**。悬浮窗「两三期后停更」再加固 + 定位用诊断：① 每次采集成功（`emitData`）都由原生把悬浮窗的最新期号 / 比分 / 命中记录刷新一遍（v1.87 只在没有 WebView 时才兜底，现在无条件走），JS 在线时随后推权威数据覆盖（同期号去重），JS 掉线、桥卡住或推送丢失时悬浮窗也照常一期期往前走；② 「我的 → 采集健康」新增「悬浮窗刷新」一行：`JS 推送 N 次（最后 X 前）· 原生续读 M 次 · 视图刷新 K 次` + 窗口是否挂载，`applyFromPrefs` / `refresh` 的异常以前被静默吞掉，现在记进 prefs 并在面板显示原文（`悬浮窗错误`），一眼能看出卡在 JS 推送、原生写入还是视图刷新；③ `updateDesktopForecast` 桥不在 / 参数非法时返回 `{ok:false, reason}`，JS 写入操作日志。新增 `tests/v188-overlay-diag.test.js`。
>
> **v1.87 已发布**。查清「悬浮窗还是会停更、切回 App 就恢复、数据都在」的根因：**采集中 Activity 在后台被系统回收**（内存回收或开发者选项「不保留活动」）—— 悬浮窗是 Application Context + 前台服务托管的所以还在，但 Activity 里的 WebView 已销毁、JS 不再推送 `updateDesktopForecast`，悬浮窗只能停在旧数据；回到 App 时页面重建、`flushPendingData` 把队列里暂存的数据一次性补发，所以数据一条不少。修复：① **原生兜底**：`ScreenCapturePlugin.emitData` 在 `safeNotify` 失败（没有 WebView）时调用 `nativeOverlayFallback`，用采集线程直接拿到的红蓝 / 期号更新 `DesktopState`（最新期号、最新比分、前五期命中记录，命中按最后一次预测倾向判定，与 `Stats.judge` 同口径），概率保留最后一次预测值并 `PredictOverlay.refresh`，页面死掉期间悬浮窗仍持续「读取」；② **启动窗口透明**：`AppTheme.NoActionBarLaunch` 的 `windowSplashScreenBackground` / `windowSplashScreenAnimatedIcon` 改透明，窗口底色改由 `MainActivity.onCreate` 在 `super.onCreate` **之前**按当前皮肤色写入，暗色 / 赛博等皮肤切回 App 不再闪一帧浅色；③ **诊断**：`MainActivity.onDestroy` 在采集中被回收时 `DesktopState.notePageReclaimed` 计数、`flushPendingData` 记补发期数，`getDiag` 新增 `pageReclaimed` / `pendingFlushed`，日志页与「采集健康」面板会显示「后台页面回收 N 次 · 补发 M 期」。新增 `tests/v187-native-overlay-fallback.test.js`。
>
> **v1.86 已发布**。修复「悬浮窗跑两期左右就不再刷新、但 App 内仍正常读取」：根因是悬浮窗数据推送只在 `renderForecast` 末尾调用，一旦某个视图渲染抛异常（历史表 / 图表 / 预测卡任一环），调用栈就断在那里——记录照常入库、抓帧面板照常刷新（所以 App 里看一切正常），但 `updateDesktopForecast` 再没被调用，原生 prefs 不更新，悬浮窗就停在旧数据上。修复：① `handleNewData` 里 `renderAll` / `renderHistory` / `syncDesktopForecast` 各自独立 try/catch，渲染异常只记一条日志（日志页可见「界面渲染异常 xxx：…」）并跳过该视图；② 新增 `syncDesktopForecast()` 直接从 `Store.state` 取当前预测与命中历史推给原生，不依赖任何视图渲染是否成功，`pushDesktopForecast` 加同内容 20 秒去重；③ 5 秒推送心跳 + 原生看门狗闭环：`PredictOverlay.reapply` 每秒巡检 `DesktopState.getForecastTime`，采集中超过 15 秒没新推送就 `eval` 派发 `dm-overlay-resync`（最多 10 秒戳一次），页面收到后立刻强制重推；④ 原生 `isCapturing()` 兜底读 `CaptureService.isPolling()`（Activity 重建后插件实例换新也不影响判断），`updateDesktopForecast` 在桥为 null 时直接 resolve 不再空指针。新增 `tests/v186-overlay-resilient.test.js`（22/22，含「故意让 Predict.settle 抛异常，断言数据仍入库且 updateDesktopForecast 仍被调用」的行为用例）。
>
> **v1.85 已发布**。修复「悬浮窗跑几分钟后点悬浮窗切回 App 会白屏闪一下」：① 悬浮窗继续由带常驻通知的 `specialUse` 前台服务 `OverlayKeepAliveService` 托管（`startForegroundService`），通知 ID 由 9102 改为 **9104**（原先与 `CaptureService` 的告警通知 9102 撞号，会互相覆盖导致前台服务掉级），服务被系统重启时在 `onStartCommand` 里用 Application Context 重新 `PredictOverlay.refresh()` 挂回悬浮窗；② 接入系统 SplashScreen API：`MainActivity.onCreate` 先 `SplashScreen.installSplashScreen(this)`，启动主题 `AppTheme.NoActionBarLaunch` 去掉原来整张白底 `@drawable/splash`，改为 `windowSplashScreenBackground` / `android:windowBackground` / `colorBackground` = `@color/app_window_bg`（`#f2f4f8`，与浅色皮肤一致），`postSplashScreenTheme` 指回 `AppTheme.NoActionBar`；③ 换肤时 `Store.applyTheme()` 把背景色经 `NativeCapture.setUiBackground` → `ScreenCapturePlugin.setUiBackground` → `MainActivity.saveUiBg` 落盘到 `predict_ui.window_bg` 并立刻改当前 window 与 WebView 底色，`onCreate` 优先用 `onSaveInstanceState` 存下的 `dm_ui_bg`、否则读 prefs，所以冷启动和 Activity 重建都用当前皮肤的底色；④ 状态恢复：`onSaveInstanceState` 存 `dm_ui_bg`，业务数据本来在 WebView `localStorage`，重建后 `init()` 自动回读；⑤ 切回/重建期间没有桥时，`ScreenCapturePlugin` 把 `captureData` 先存进静态队列（上限 100 条），新插件 `load()` 时补发；⑥ 泄漏：`ScreenCapturePlugin.handleOnDestroy` 清掉静态 `current` 与待决 `PluginCall`（原先静态单例把 Plugin → Bridge → Activity / WebView 一直拖住），`PredictOverlay.detach` 先移除 `reapply` 回调再清 `wm` / `lp` / 各视图引用。另：`captureData` 的 JS 回调加了 try/catch，单帧渲染异常不会中断后续帧。离线环境无 LeakCanary 依赖缓存，泄漏改为静态审计（逐条核对静态字段持有链）。
>
> **v1.84 已发布**。实时悬浮窗第二行改为只显示概率大的一侧；新增每秒自动重读最新数据并重绘的兜底，避免运行几期后偶尔停在旧画面。
>
> **v1.83 已发布**。实时悬浮窗第二行同时显示两侧概率（倾向侧在前、红蓝各自上色），去掉原来的第三行副行，下面直接接前五期命中记录。
>
> **v1.82 已发布**。「我的」页主题皮肤 4 个按钮固定一行展示（≤430px 收紧字号与内边距并把「界面主题」标签改为上下排，320/360/390 三档实测同一行、无裁切、无横向溢出）；移除桌面小组件（设置页入口、`PredictWidgetProvider` / 布局 / 清单声明 / `pinWidget` 原生方法全部删除），桌面显示只保留实时悬浮窗；悬浮窗标题改为「算力预测 / AI预测 · 最新期号」，副行只显示另一侧概率，底部列出前五期命中记录（期号 · 比分 · 是否命中，命中红 / 未中绿）；首页刷新改用预置基线与分帧异步回放；倒计时读秒阶段抓帧实拍三格表头不再显示「倒计时中」，蓝/红表头直接显示识别出的数字（本帧 caption 或 onData 写入值，无数字时用「—」占位），期号表头保留上一期状态（已写入 / 识别中 / 上一期 N）；采集引擎面板隐藏「基准图」行（#capBaseline 移除，meta-line 只剩轮询周期 / 期号判定 / 倒计时选区 3 行）。新增 `tests/v182-countdown-num.test.js`。
>
> **v1.81 已发布**。全部 6 个皮肤下顶栏「停止」按钮改成醒目的红色实底 + 白字 + 实心方块图标（原来和「选区」同为 `--panel-2` 灰底细边，混在顶栏里看不出来）：浅色 / 深色 `#c9302c`、赛博霓虹粉 `#ff3d81` 深字发光、液态玻璃半透红玻璃、蜡笔小新 `#c8102e` 白描边硬投影、漫画波点 `#b8102c` 白描边黄硬投影；字/底对比全部 ≥ 4.5（5.33–6.67），禁用态仍保持 45% 压暗。新增 `tests/v181-stop-btn.test.js`（6 皮肤 × 320/360/390 × 6 项 = 108/108），`npm test` 32/32。
>
> **v1.80 已发布**。蜡笔小新（`action`）与漫画波点（`comic-pop`）两个皮肤下，「实测命中率 vs 基线」与下面的「命中记录」合为同一模块、同在一张卡里：整组只保留外层 `#accGroup` 的边框 / 圆角 / 阴影，内层 `.acc-card` 改为透明无框无阴影（此前是两个皮肤把外框清掉、只留内层卡，命中记录裸露在卡外）；漫画波点卡内分隔线改 2px 粗虚线。其余四个皮肤（浅色 / 深色 / 赛博 / 液态玻璃）保持原有表现。新增 `tests/v180-acc-module-card.test.js`（两皮肤 × 320/360/390 各 5 项 + 四皮肤回归 4 项，共 34/34）。
>
> **v1.79 已发布**。采集计数区重排：「按期号写入」并入第一行第 2 位，与「抓帧 / 识别保存 / 识别失败」同一行四列（启用期号时 4 列等宽，未启用时收回 3 列），不再单独占第二行、不再折行；320/360/390 三档实测四格同一行、文字不裁切不换行、无横向溢出，新增 `tests/v179-counter-row.test.js`（21/21），`npm test` 30/30。
>
> **v1.78 已发布**。抓帧模块去掉「无变化跳过 / 同号重复跳过 / 期号未读出回退 / 推断漏采期数」四类判定：每帧识别成功的红蓝都直接写入，期号相同或红蓝数字相同也照常保存，期号未读出时不带期号保存，不再回退画面判定，也不再推断漏采期数；界面同步移除对应的四个计数（保留抓帧 / 识别保存 / 识别失败 / 按期号写入）。首页「算力预测」页签移除六算法柱状图（六路实测命中率明细表）。`npm test` 29/29。
>
> **v1.77 已发布**。修复设置页「主题皮肤」4 个按钮在窄屏（320/360px）把整页撑出横向滚动（scrollWidth 371 > 视口），横向滚动又让 fixed 顶栏 / 底栏相对内容错位，表现为「底栏消失、顶栏与其他页不一样」。修复：`.theme-seg` 列宽改 `minmax(0,1fr)`、按钮 `min-width:0` 且色块与内边距在窄屏收紧；`<390px` 时皮肤组改 2×2 排布。新增 `tests/v176-settings-overflow.test.js`（320/360/390 各 5 项：无溢出、4 按钮不裁切、触控 ≥44、顶栏底栏在视口内、0 报错），`npm test` 29/29。
>
> **v1.76 已发布**。新增第 4 套主题皮肤「漫画波点」（`comic-pop`）：奶油白底 + 黑色小圆点波点背景、粗黑 3.5px 描边 + 6px 硬投影、猩红斜切标题条与贴纸期号徽章、斜切激活页签、硬朗压缩字体，黑白波点 + 强漫画风。同时移除顶部「屏幕采集 / 未采集」整条控制条（`--ctrl-h` 归零，采集状态改由开始按钮的「采集中」态表达），顶栏右侧保留选区 / 开始 / 停止按钮。同步更新 `tests/action-theme.test.js`（主题按钮 6→7）、`tests/glass-theme.test.js`（btnCount 6→7）、`tests/v161-a11y-design.test.js`（皮肤 3→4、首页结构断言改为控制条已移除）、`tests/capture-recovery.test.js`（改用按钮态断言）、`tests/v172-nav-flash.test.js`（导航选择器去掉控制条），`npm test` 28/28。
>
> **v1.75 已发布**。移除「实时屏幕数据」区块更新数据时的换号特效：蜡笔小新主题下蓝 / 红号码变化不再播放蓝白红横向扫光、数字周围扩散的蓝 / 红能量环与数字脉冲，号码更新只静默刷新数字（JS 删掉 `playNumberWave` 及换号检测，CSS 删掉 `wave-fire` / `wave-blue` / `wave-red`、对应 `::before` / `::after` 伪元素与 `cast-wave-sweep` / `cast-wave-ring` / `cast-num-pop` 关键帧）。`tests/action-theme.test.js` 同步改为断言「连续换号只更新数字、不出现任何光波类与动画」。
>
> **v1.74 已发布**。继续加固「蜡笔小新皮肤下，新一期数据到来时顶栏 / 底栏闪一下」（重点是 App 缩成小窗口 / 分屏时仍会闪）。根因：小窗口下 WebView 合成层预算收紧、常降级为软件光栅化，v1.73 的 `will-change` 只是优化提示不足以保证独立层；同时顶栏状态点的呼吸动画（`pulse 1.2s infinite`）没有独立层持续重绘顶栏，页面与导航的 `transition: background .2s` 在窗口尺寸变化时放大重绘。修复（纯 CSS、视觉零变化）：背景层 `body::before` 加 `translateZ(0)` + `will-change:transform` + `contain:layout paint style`，缓存三层渐变（含 `repeating-conic-gradient` 放射网格）的光栅化结果不再每帧重算；三条导航显式 `translateX(-50%) translateZ(0)`（保留居中）+ `backface-visibility:hidden` + `will-change:transform` 并关闭 `transition`；顶栏状态点单独提升为合成层（`will-change:opacity` + `translateZ(0)`）；蜡笔小新主题的 `html` / `body` 关闭 `transition`。`tests/v172-nav-flash.test.js` 扩到静态 20 项 + 3 个视口（320×480 / 360×640 / 390×844）各 6 帧顶 / 底栏 PNG 逐字节一致、几何不变，`npm test` 28/28。
>
> **v1.73 已发布**。修复「蜡笔小新皮肤下，新一期数据到来时顶栏 / 底栏闪一下」（非终极6、无红光场景）。两处根因：① 主题背景直接挂在 `body` 上并用了 `background-attachment:fixed` 的三层大渐变（含 `repeating-conic-gradient` 放射网格），每期数据到来触发内容重绘（历史表、趋势图、概率卡闪烁、换号光波）都会连带固定附件背景整屏重刷；② 顶栏 / 控制条 / 底栏只有不透明纯色、没有独立合成层，重绘光栅化时跟内容在同一批 tile 上，WebView 下表现为导航栏「闪一下又恢复」（cyber / glass 主题导航带 `backdrop-filter` 自带合成层，不受影响）。修复（纯 CSS、视觉零变化）：背景整体搬到 `body::before` 独立固定层（`position:fixed` + `z-index:-1` 垫底，`body` 透明、删掉 `background-attachment:fixed`），三层渐变图案与观感完全不变；三条导航栏加 `will-change:transform` 强制独立合成层双保险。新增 `tests/v172-nav-flash.test.js`（静态 10 项 + Playwright：连续 3 期新数据、光波进行中 / 结束 6 次采样顶 / 底栏 PNG 逐字节一致、几何位置不变），`npm test` 28/28。
>
> **v1.72 已发布**。四处修复。① 抓帧实拍蓝/红表头重复文字：表头已有粗体「蓝」「红」，原生回传的标注又带「蓝：」「红：」前缀，界面显示前统一剥掉开头的颜色标签（`stripSideLabel`），不再出现「蓝 蓝：倒计时中」。② 修复「红 0 被识别成红 1」：`GlyphShape.zeroRingVeto` 用「单个居中大环」结构证据硬否决 OCR/模板读出的 1/2/3/5/7 并纠回 0，模板推翻也不得再把 0 拉回 1；真 1/6/9、假光晕环与双环 8 不受影响。③ 首页四处问号按钮（口径声明 / 实测判定 / 六路脚注 / 序列模式剔除提示）与前面文字垂直居中对齐（`vertical-align:0`，不再下沉 3px）。④ 「我的 → 关于预测系统」行后面的问号已去掉。新增 `tests/v171-zero-ring.test.js`（静态 8 项 + 编译真实 `GlyphShape.java` 跑 9/9），`npm test` 27/27。
>
> **v1.71 已发布**。四处改进。① 终极6 概率过半时的红光只保留左右两条全高光带，去掉上下两边（上下 34px 光带会压在顶栏/底栏导航上），左右两条从屏幕最上到最下全屏展示、向内侧渐隐，`pointer-events:none` 不拦截点击，z-index 仍低于导航。② 首页长字段收进问号气泡：预测口径声明、实测判定句、六路明细脚注、序列模式剔除提示都压成一行短摘要 + 问号按钮，点问号弹出完整说明（含免责声明、p 值与 pp 解释），复用 `.help-q` / `showTip` 机制。③ 用用户上传的 715 条备份记录合并历史数据（合计 2190 条，过滤序列 1840）重训四个 XGBoost 模型（训练样本 1839、39 折滚动回测 1539 期）：大小 48.99%/基线 55.75%/AUC 0.4835、蓝单双 49.97%/48.80%/0.5064、红单双 51.07%/51.46%/0.5126、终极6 92.40%/94.15%/0.5080，结论仍无可用信号；新模型已写入 `ai-models/` 并打包进 APK。④ 新增 `tests/v171-home-help.test.js`（40 项），`npm test` 26/26。
>
> **v1.70 已发布**。修复两个界面问题。① 算力预测 / AI 预测页签切换无效：`renderForecastCaveat` 引用了未声明的 `state` 变量，点 AI 预测时抛 ReferenceError、渲染中断、页签停在原处；补 `var state = Store.state;` 后两个页签可正常来回切换，徽章（六算法并行 / XGBoost）与口径声明同步更新。② 蜡笔小新皮肤实时数据变化时顶部 / 底部导航栏样式闪一下又恢复：终极6 概率过半时的全屏红光层 `.u6-edge-glow` 原 `z-index: 900`，上下两条 34px 光带压在 `topbar` / `bottom-nav`（z-index 40）上，数据变化让终极6 概率在 50% 阈值附近反复越线、红光反复亮灭；已将红光层降为 `z-index: 30`（仍高于普通内容、低于导航与弹层，不拦截点击），红光保留但不再遮挡导航。新增 `tests/v170-tab-glow.test.js`（16 项），`npm test` 25/25。
>
> **v1.69 已发布**。三处改进。① AI 预测实测命中率与算力预测完全同口径：不再展示训练时的验证集准确率（val_acc），改为样本外逐期回放实测（逐期回放历史、每期只用此前数据构造特征推理，与 `Lanes.compute` 同一套 walkforward 口径），同样显示「命中 X / Y 期」、同窗口恒猜多数侧基线与 ±pp 差距；快照持久化（`datamonitor.aiWalkSnap.v1`）按「期数+末期时间戳」增量回放，1400 期全量约 85ms、增量毫秒级。② 去掉所有「滚动回测」字样，统一为「样本外回放」。③ 历史模块导入数据改为增量合并：`Store.mergeRecords` 期号相同 → 覆盖更新（修正误录），新期号 → 追加，非法记录跳过，现有数据不会被删除；JSON 备份、CSV、自动备份恢复、外部分享备份四条导入路径全部生效，导入结果提示新增/更新条数。`replaceState` 保留（恢复出厂与旧测试兼容）。新增 `tests/v169-merge-import.test.js`（13 项），`npm test` 24/24。
>
> **v1.68 已发布**。修复「倒计时读秒阶段抓帧实拍被清成占位、样式变形」与「设置轮询间隔无效」两个问题。① 倒计时读秒阶段不再每秒清空抓帧实拍：旧版每 1 秒把期号 / 蓝 / 红三格刷成「等待倒计时结束」占位文字，与旧图叠加、期号格缩成 10px 小字导致布局变形。现在倒计时阶段直接回传当前帧蓝 / 红选区实拍（下一期实时画面），期号格保留上一期识别数字并标注「倒计时中」，布局稳定不变形；识别阶段的单帧未读出同样保留上一期数字，不再闪「等待抓帧」。② 轮询间隔设置彻底修复：Capacitor 的 `getLong()` 只认 Long 类型，JS 传来的 JSON 数字会静默落回默认值 10000，导致设置 2 / 5 秒永远无效——`ScreenCapturePlugin` 改用兼容数值读取（`numberArg`，同 `DataFilePlugin` 的既有教训）。同时新增采集中即时生效通道：`setCaptureInterval` 以 `ACTION_UPDATE_INTERVAL` 重入前台服务，不重建投影通道、不重置选区，轮询线程下一帧立即按新周期抓帧（`intervalMs` 改 volatile），不用停止再开始。新增 `tests/v168-preview-interval.test.js`（27 项），`npm test` 23/23。
>
> **v1.67 已发布**。修复「期号与蓝红抓帧一直停在等待倒计时、永远不抓帧」：目标软件倒计时不会出现 0（尾段走完直接跳回下一轮开头），旧版只在读到 0 或连续两帧读不出时才结束倒计时，因此会永远卡在 COUNTDOWN。`CountdownGate` 新增「读数变大即回绕」判定（该软件倒计时只减不增），立即结束倒计时并在同一帧进入识别；仍兼容读到 0 与连续两帧读不出；另加「读数连续 8 帧完全不变」（疑似误读 / 框偏）兜底。`finishRecognizePhase` 与事件文案标注结束原因（回绕 / 0 / 数字消失 / 读数不变）。新增 `tests/v167-countdown-wrap.test.js`（18 项），`npm test` 22/22。
>
> **v1.66 已发布**。终极6 概率过半的屏幕四边红光明显增强：边光宽度 26px→34px、峰值透明度大幅提高（动画幅度 0.12~0.42 → 0.30~0.92，边光底色透明度 0.62→0.95），闪动频率与终极6概率数字的闪动完全一致（同为 0.7 秒往返节奏）；减少动态效果设置下静态红光也相应加浓。
>
> **v1.65 已发布**。新增可选「倒计时选区」：框选界面增加青色倒计时框（再点一次可取消），选区协议扩展为 `蓝;红[;期号][;倒计时]`（只框倒计时不框期号时第三段留空），旧两段协议完全兼容。原生新增 `CountdownGate` 状态机与 `captureCountdown` 事件：倒计时阶段每 1 秒抓帧读秒（支持 `08` / `倒计时 12 秒` / `00:08` 等格式）并同步到采集引擎面板与「倒计时中」徽标，不识别红蓝也不写数据；读到 0 或连续两帧读不出即进入识别阶段抓期号与红蓝；没识别出来每 2 秒抓帧一次重试，识别出来后切回倒计时阶段重新读秒。`CaptureService` 改为按阶段动态间隔轮询；未框倒计时框时沿用原链路。新增 `tests/v165-countdown-gate-java.test.js`（21 项）与 `tests/v165-countdown-ui.test.js`（18 项），`npm test` 21/21。

> **v1.64 已构建并上传 TOS**。四个问题一次修好：① 终极6 概率过半时屏幕四边闪动透明淡淡红光（`.u6-edge-glow`，不拦截点击、尊重 `prefers-reduced-motion`）。② 抓帧实拍期号格改为直接显示抓帧识别的具体数字（`#frameIssueNum`），采集前显示「等待抓帧」。③ 「期号判定」与抓帧识别期号同步：原生 `capturePreviewPair` 补传 `issueNumber` / `savedIssue`，界面每帧显示同一期号并标注「判定中 / 已写入」，已写入期号独立记账以防 onData 误判重复。④ 修偶发识别成功却不保存、跳过一两期才保存：期号区换画面时不再短路跳过，`IssueGate` 对「期号滞后 / 回退」暂存候选，连续两帧数字一致即按推断新期补写，并按判定后的期号回传 JS。新增 `tests/v164-issue-sync.test.js`（21 项）与 `tests/v164-issue-gate-java.test.js`（7 项 Java 判定器直测）。

> **v1.63 已构建并上传 TOS**。抓帧实拍标题「每帧更新」改为「每期更新」，移除「三个选区各认一个数字」副标题；「我的」页把 12 段长说明文字（采集链路 / 识别引擎 / 屏幕常亮 / 选区记忆 / 倒计时浮层 / 采集健康 / 备份与恢复 / AI 模型 / 桌面显示 / 悬浮窗 / 小组件 / 免责声明）收进对应位置的问号按钮，点问号弹出气泡（复用 `.badge-tip`，动态文案现读现显），「我的」页实际显示字数 1428 → 431。

> **v1.62 已构建并上传 TOS**。抓帧实拍重排：期号 / 蓝 / 红三张实拍合并同一行三列（期号第一位），未启用期号选区时蓝 / 红自动均分整行；移除历史页「导出当天数据」按钮。

> **v1.61 已构建并上传 TOS**（Impeccable 设计评审后按 P0→P1→P2 改造，首页视觉保持不变）。① 无障碍：放开缩放、语义 h1、`:focus-visible`、全表单标签、5 个弹层 ARIA + Esc 关闭 + Tab 焦点陷阱 + 焦点归位。② 历史页：8 个同权按钮收成 2 行（筛选 / 主导出 / 更多导出 / 导入），清空独立危险区，空状态加角色插画与引导按钮。③ 主题与触控：主题分「明暗模式 / 主题皮肤」两组加色块预览，触控目标 ≥44px，主按钮自动计算同色系加深 token 满足对比度 ≥4.5:1。新增 `tests/v161-a11y-design.test.js` 21 项，`npm test` 17/17。

> **v1.60 已构建并上传 TOS**（用户从 5 个候选试听中选定 1 号「金币叮咚」）。`celebrate.js` 在触发瞬间短震 180ms 后延迟 500ms 播放三声上行清脆铃音 + 高音泛音（Web Audio 纯本地合成，零联网、零音频文件）；点「开始」或任意首次交互即解锁音频，避免后台命中被 WebView 静音；3 秒满强度 + 2 秒渐隐节奏保持不变。`tests/ultimate-celebrate.test.js` 扩至 22 项（含 0.5 秒前不响、0.5 秒后频率与发声时机校验），`npm test` 17/17。

> **v1.59 已构建并上传 TOS**（用户反馈「终极6出来了特效太快了，改成短暂手机震动并在3秒后特效逐渐消失」）。`celebrate.js` 改为：触发瞬间短震 180ms（`ScreenCapturePlugin.vibrate` 原生 `Vibrator`/`VibratorManager`，浏览器回退 `navigator.vibrate`），「终极6!」文字与撒花/礼炮满强度保持 3 秒，3 秒后 2 秒线性淡出并收尾；纸片下落更慢并带左右摆动，3 秒内分 5 批补放礼炮，避免一闪而过。CSS 移除 1.8s `fxPop` 动画，改由 JS 逐帧同步文字与画布透明度。新增 `tests/ultimate-celebrate.test.js` 16 项，`npm test` 16/16。

> **v1.58 已构建并上传 TOS**（用户反馈「点击刷新诊断，没有反应，也没有提示」→ 热修）。`renderCaptureDiag(true)` 增加刷新中态（按钮禁用 + 「刷新中…」）、「最近刷新」时间戳、徽标状态（正常/授权失效/读取失败/仅安装版）与 toast 提示；浏览器预览点刷新明确说明「完整诊断请在安装版查看」；`native.js` 的 `getDiag()` 不再吞掉原生桥异常，失败时如实显示「诊断读取失败：…」而不是误报「授权失效」。`tests/v157-features.test.js` 扩至 44 项（含原生成功/失败两条刷新路径），`npm test` 15/15。

> **v1.57 已构建并上传 TOS**（用户指令「做1，2，7，10条」——自动备份、采集失效系统通知、采集健康面板、周报/月报导出）。四项改动：

- **自动本地备份**：每天首次打开自动把全量数据（记录/关注规则/推测统计/下一期号）写入应用私有目录（`DataFilePlugin` 新增 `writePrivateFile/listPrivateFiles/readPrivateFile/deletePrivateFile`，免存储权限），文件名 `自动备份_YYYY-MM-DD.json`，滚动保留最近 7 份；超过 3 天没成功备份，首页顶部出现提醒条。「我的」新增「备份与恢复」面板：显示上次备份时间/保留份数/数据量，可「立即备份」，文件列表可「查看恢复」（与现有 `Store.validateBackup` 导入校验同一条链路，合并语义）。
- **采集失效系统通知**：`CaptureService` 新增 `capture_alert` 通知渠道（IMPORTANCE_DEFAULT）与 `postCaptureAlert()`——投影失效（轮询循环检测 `!isReady()`）或建通道失败时，前台不可见即发系统通知（BigTextStyle，点击直达 MainActivity，`AUTO_CANCEL`），Android 13+ 未授通知权限时静默跳过；前台可见时不发（界面已有 toast），通知失败不影响采集主流程。
- **采集健康面板**：`ScreenCapturePlugin` 新增 `getDiag()`（ready/running/lastError/lastGrabBlack/mlKitReady/region 只读快照），`js/native.js` 暴露 `getDiag()`；「我的」新增「采集健康」面板渲染投影授权/采集服务/ML Kit 引擎/最近原生错误/本次心跳（帧数、保存、失败、期号判定计数），浏览器降级显示「仅安装版可用」。
- **周报 / 月报导出**：历史页新增「周报」「月报」按钮——近 7/30 天窗口内样本量、四项概率（蓝大/红大/和局/终极6，含与上一窗口对比）、算力与 AI 预测命中率、数据质量（异常期）、每日明细；导出 JSON（完整结构）+ 摘要 toast；窗口无数据不导出。
- **验证**：新增 `tests/v157-features.test.js` 36 项全过（提醒条显隐、假桥备份/清理/恢复、周报月报数字口径、7 天空窗口不导出、原生 Java 静态检查），`npm test` 15/15 通过；`assembleRelease` 成功。版本号：`APP_VERSION='1.57'` / `sw.js` 缓存 `datamonitor-v1.57` / `build.gradle` `versionCode 157 / versionName "1.57"` / `package.json 1.5.7`。

> **v1.56 已打包并上传 TOS + 推送 git**（用户截图报错「直接点击开始。报错了，无法开始。」→ 热修）。v1.55 的 `initFromService()` 在建立投影会话前调用 `releaseProjection()` 回收旧会话，而该函数会把 `pendingData` 清空，导致 `getMediaProjection(pendingResultCode, pendingData)` 收到空 token 必然返回 null。修复为先取局部 `tokenCode`/`tokenData` 再释放。TOS 三件套：`predict-update.zip`（universal，sha256 `c2fcc25d…3a7571`）/ `predict-update-arm64.zip`（`2fc693ac…c04b687`）/ `latest.json`（1.56/156），远端哈希一致，模拟 1.47 客户端弹窗 PASS；git 提交 `904b962` 已推送。

> **v1.55 已打包并上传 TOS + 推送 git**（用户指令「可以，6 条都改，改完上传TOS和推送git」）。修复抓帧识别运行约两小时后静默失效（非典型内存泄漏：投影被系统停止后链路空转 + ML Kit 超时任务堆积 + reader 未 close 等），7 项修复详见 git 提交 `25b1702`。TOS 三件套已覆盖，远端哈希一致，1.47 客户端弹窗 PASS。

> **v1.46 已打包并上传 TOS**（用户后续指令「上传tos」）。本地产物 `预测系统-v1.46液态玻璃版.apk`（universal，22.72MB）/ `-arm64.apk`（16.48MB），`versionCode 146 / versionName 1.46`。TOS 三件套已覆盖：`predict-update.zip`（sha256 `05f50171…`）/ `predict-update-arm64.zip`（`ee378d1e…`）/ `latest.json`（1.46/146），远端下载哈希与本地完全一致，响应头 `no-cache`，1.44 客户端实测正确弹出「发现新版本 v1.46」。

> **v1.47 已打包并上传 TOS**（用户指令「上传tos」）。本地产物 `预测系统-v1.47修复版.apk`（universal，22.72MB）/ `-arm64.apk`（16.48MB），`versionCode 147 / versionName 1.47`。TOS 三件套已覆盖：`predict-update.zip`（sha256 `031f19ae…`）/ `predict-update-arm64.zip`（`f64e884b…`）/ `latest.json`（1.47/147，**含 `sha256` 与 `sha256Arm64`**），远端下载哈希与本地完全一致，响应头 `no-cache`，1.44 客户端实测正确弹出「发现新版本 v1.47」。从本版起客户端强制校验更新包哈希，清单必须同时带这两个字段。

> **v1.51 已构建并上传 TOS**（用户指令「新增期，训练模型！训练完的结果。帮我打包进apk里面，然后上传tos」）。把 `tools/data/预测系统当天数据_2026-12-24.json`（274 期，期 2358–2627 及 4 条期号误读 81761–81764）与历史 1201 期按时间合并去重为 `tools/data/预测系统合计_2026-12-24.json`（1475 期），用 `tools/train_final.py` 全量重训 4 个内置模型并覆盖 `ai-models/`，旧模型备份在 `build-temp/backup-ai-models-v150/`。滚动时间回测（24 折 / 939 期）结果：

> | 模型 | 命中率 | 多数类基线 | AUC | 结论 |
> |---|---|---|---|---|
> | 大小（红大/蓝大） | 47.60% | 56.02% | 0.4706 | 无可用信号（等同随机） |
> | 蓝单双 | 51.76% | 47.07% | 0.5301 | 存在微弱信号 |
> | 红单双 | 50.48% | 50.69% | 0.5021 | 无可用信号（等同随机） |
> | 终极6 | 92.65% | 94.36% | 0.4865 | 无可用信号（等同随机） |
>
> 训练样本 1239 期（过滤序列 1240 期），`trainedAt 2026-12-24T15:07`；浏览器端加载与推理验证通过，`npm test` 12/12，APK 内 `ai-models/meta.json` 已确认新模型。TOS 三件套：`predict-update.zip`（22.74 MB，sha256 `c1e8a0e2bf0261733ac686e0ad3162ce61856f4a87264c7dc319d7c7d2fad3cc`）/ `predict-update-arm64.zip`（16.50 MB，sha256 `256e0177480b094677141ab2a150e95ff61754f8050fd1fa020b3fe12a34b25d`）/ `latest.json`（1.51/151，含两个 sha256，`no-cache`）；远端哈希一致，模拟 v1.47 客户端正确弹出「发现新版本 v1.51」。版本号：`APP_VERSION='1.51'` / `sw.js` 缓存 `datamonitor-v1.51` / `build.gradle` `versionCode 151 / versionName "1.51"` / `package.json 1.5.1`。OSS 通道未动。

> **v1.50 已构建并上传 TOS**（用户指令「选区的时候提示文字位置改成底部位置，不然挡住选框了，改完上传tos」）。仅调整 `RegionSelectActivity` 提示文字布局：由顶部 `topMargin=48` 改为底部按钮栏上方的垂直容器内居中显示，字号 12、内边距收紧，不再遮挡顶部期号框与蓝红选框。TOS 三件套已覆盖：`predict-update.zip`（universal，22.74 MB，sha256 `1540912878b4f72d05050cb635a6c5f664bf30c2d0496a0a2d8e11aca2770490`）/ `predict-update-arm64.zip`（16.50 MB，sha256 `71f0bfcab866c8d45cb89e1490febccc467ef5ff91de496f4ca5c9a8011a4a25`）/ `latest.json`（1.50/150，含 `sha256` 与 `sha256Arm64`，`no-cache`）。远端下载哈希与本地完全一致，模拟 v1.47 客户端实测弹出「发现新版本 v1.50」，0 报错；OSS 通道未动。版本号为 `APP_VERSION='1.50'` / `sw.js` 缓存 `datamonitor-v1.50` / `build.gradle` `versionCode 150 / versionName "1.50"` / `package.json 1.5.0`。

> **v1.49 已构建并上传 TOS**（用户指令「只上传TOS」）。TOS 三件套已覆盖：`predict-update.zip`（universal，22.74 MB，sha256 `fb544a582ec2bd9e38ce02e5293849b47942f8d472cdaf0f182fc5e1c782b2df`）/ `predict-update-arm64.zip`（16.50 MB，sha256 `a03e2c52e2b810d3fe123314b616525507299c609df81c517e77fa7ce4812d9e`）/ `latest.json`（1.49/149，含 `sha256` 与 `sha256Arm64`，`no-cache`）。远端下载哈希与本地一致，模拟 v1.47 客户端实测弹出「发现新版本 v1.49」。版本号为 `APP_VERSION='1.49'` / `sw.js` 缓存 `datamonitor-v1.49` / `build.gradle` `versionCode 149 / versionName "1.49"` / `package.json 1.4.9`。本轮改动：首页移除「录制样本核对」模块并删除对应代码；「采集中」按钮图标改为可爱小猫脸。同时包含 v1.48 的期号优先采集与可选期号选区（v1.48 未单独上传 TOS，由本版一并发布）。OSS 通道未动。

本轮改动（v1.49，首页精简 + 采集中图标）：

- **移除录制样本核对**：删除首页 `#replayPanel` 面板、`js/app.js` 回放逻辑、`css/style.css` 回放样式、`js/issue-tracker.js` 的 `replay`/`describe`，以及 `tools/replay-check.js`、`tools/make-replay-sample.js` 与示例样本；期号判定器 `createGuard` 及单测（`tests/issue-guard.test.js`）保留。
- **可爱小猫图标**：「采集中」按钮的三条竖线换成奶黄小猫脸（眯眼笑、粉腮红、粉耳内），随呼吸轻轻点头，尊重系统「减少动态效果」设置，赛博/玻璃/默认三套主题均清晰可辨。
- **验证**：`npm test` 12/12 通过（含新增的「模块已移除」「小猫图标」断言），`assembleDebug` 成功，包内确认无 `replayPanel`、有 `cat-face`，TOS 远端哈希校验与更新链路测试通过。

本轮改动（v1.47，系统性问题修复 + 按日期导出）：

- **数据口径**：`Stats.computeStats()` 统一过滤 `abnormal`，异常期不再进概率分母与和局计数；新增 `rawTotal`/`skipped`，历史汇总显示「共 N 期 · 有效 M 期」。
- **更新安全**：`latest.json` 增加 `sha256`/`sha256Arm64`；原生 `AppUpdaterPlugin` 下载完成后先校验 SHA-256 再安装，不符即丢弃；`getAbi()` 让 arm64 设备选 arm64 包；清单缺校验信息时客户端拒绝下载；`force` 字段生效（强制更新不可关闭）。
- **升级稳定**：`android/app/keystore/debug.keystore` 收进项目并在 `build.gradle` 显式引用，换机器签名不变（证书 SHA-256 仍为 `b587331f…`）。
- **期号同步**：`Store.syncNextIssue()` 在新增/导入/清空记录时统一推进 `nextIssue`，API 带 `issue` 也不再脱钩。
- **PWA 与提示**：`sw.js` 对 `latest.json` 走 network-first，修复 Web/PWA 检查更新失效；`Store.save()` 失败时弹可见提示，不再静默丢数据。
- **隐私与校验**：`allowBackup=false`、`usesCleartextTraffic=false`；`MANAGE_EXTERNAL_STORAGE` 因应用内文件浏览器实际依赖而保留（后续改系统 SAF 可移除）；备份 JSON 严格校验字段类型与记录数上限，损坏文件不再污染状态。
- **新功能**：历史页「按日期导出」——多个离散日期（可增删、自动去重）或日期区间筛选，导出 JSON / CSV；返回键只关弹层，已接入统一返回栈。
- **工程化**：核心验证脚本迁入 `tests/`（含预测回归、返回栈、玻璃主题、隐藏模块、更新完整性、强制更新、期号、备份校验、日期导出、版本一致性），`npm test` 一键跑；新增 `tools/bump-version.js` 统一同步 4 处硬编码版本号。
- **已知技术债**：`js/app.js` 仍是约 2900 行单文件，cyber/glass 两套 CSS 覆盖规则重复度高；本轮已用测试入库降低回归风险，未做高风险重构拆分。

本轮改动（v1.46，新增「液态玻璃」外观主题）：

- **四版选一，最终采用 C「香槟暖玻璃」**。对比预览页见 `output/glass-skin-preview.html`（A 极光浅玻璃 / B 深海暗玻璃 / C 香槟暖玻璃 / D 霓虹果冻）。用户选 C。
- **质感构成**：米杏底 + 琥珀/暖粉流体光斑缓慢流动（`glass-flow` 20s）；顶栏、控制条、底部导航、所有面板换成 `backdrop-filter: blur(18–22px) saturate(185%)` 的磨砂玻璃；半透明白描边 + `inset 0 1px 0` 内高光 + 柔和外阴影；顶层 `.panel` 另有一条 `glass-sheen` 10s 流光扫过（只改 background 层，不占用伪元素、不改布局）。
- **主题接入方式沿用赛博主题**：`html[data-theme="glass"]` 整段 CSS 覆盖，只替换颜色/背景/阴影/滤镜，尺寸、间距、定位、flex/grid、显示方式一律不动。设置页「界面模式」新增第五个按钮「液态玻璃」。
- **四色主色调照旧可用**：`--accent` / `--accent-soft` 仍由 `Store.applyTheme()` 按主色调写入，红蓝紫青都保留；`meta[name=theme-color]` 在 glass 下改为 `#f3ece2`。
- **性能与可访问性**：动画只作用在 background-position 与 box-shadow，且 `prefers-reduced-motion: reduce` 下全部关闭。
- **版本同步**：`APP_VERSION='1.46'`、CHANGELOG 加 1.46 条目（1.45 去掉 `tag`）、`sw.js` → `datamonitor-v1.46`、`build.gradle` → `versionCode 146 / versionName "1.46"`。必须升缓存名，否则旧 SW 不会刷新 CSS。
- **验证**：`build-temp/verify-glass.js` **PASS**（5 个模式按钮、切换后 `data-theme=glass`、meta 色、磨砂滤镜、流光动画、四色主色调互不相同、390px 宽无横向溢出、0 报错）。回归：`verify-back.js` 29/29、`verify-hide-source.js` PASS、`verify-regression.js` 计算结论与数值一致且 0 报错。

上一版 v1.45（返回键）同样尚未打包上传：

项目根目录的 **`预测系统-v1.44启动性能修复版.apk`（约 24MB，universal 全 ABI，versionCode 144 / versionName 1.44）** 是当前已发布的最新安装包（另有 `-arm64.apk` 约 17MB，仅 arm64 手机）。本版修掉「首次打开加载慢、点都点不了」——把首屏那一次近 1 秒的主线程阻塞拆成了多拍小任务。TOS 通道已发布（`predict-update.zip` / `predict-update-arm64.zip`，`latest.json` 指向 1.44）。上一版 `预测系统-v1.43蓝6识别与命中率修复版...` 修掉了抓帧把「蓝 6 读成 1」的误判，以及「实测命中率」长期不随新增记录更新的问题。

本轮改动（v1.45，返回键直接退 App）：

- **现象**：点开「检查更新」看到新版本说明后，按一下返回键（或全面屏侧滑），不是关掉弹窗，而是**整个应用被退掉**。选区面板、使用方法说明、文件选择、关于页子页同样如此。
- **根因**：项目从来没有接管过返回键。`@capacitor/android` 6.2.4 的 `BridgeActivity` **没有覆写 `onBackPressed`**（反编译确认），本项目 `MainActivity` 也没有；同时 Web 层完全没有 `history.pushState` / `popstate` 栈管理，所有弹层都只是直接改 `hidden`。于是返回键一路走到系统默认行为——`finish()`。
- **Web 层：统一返回栈 `BackNav`**（`js/app.js`）。进栈的层：更新弹窗、选区面板、使用方法说明、文件选择、以及「我的 → 关于 → 功能介绍 / 版本记录」。关键设计是**最多只占一条 history 记录**：压入 `history.pushState({dmBack:1})` 作为占位，关掉一层后立刻重新压一条，所以任意一层关闭都只需要一次手势，不会随层数累加出一堆无意义的历史；层全部关掉时用 `history.back()` 把占位记录弹回，避免停在一条空记录上「按一次没反应」。
- **原生层：`OnBackPressedCallback`**（`MainActivity`）。没有覆写 `onBackPressed`，而是用官方推荐的 dispatcher 回调——当前清单未 opt-in `enableOnBackInvokedCallback`，系统仍走 `onBackPressed → dispatcher`；将来打开预测性返回也能继续生效，覆写 `onBackPressed` 在那种情况下会直接失效。
- **「Web 是否消费了返回」怎么判**：这是本方案唯一的难点。`bridge.eval(js, callback)` 内部是 `Handler.post` + `evaluateJavascript`，**没有同步返回值**；而在 UI 线程里用 `CountDownLatch` 等 `evaluateJavascript` 的回调会死锁（回调本身也排在 UI 线程）。最终选择**完全异步的两段式**：原生把返回键事件交给 `window.__dmBackHandle()`，Web 返回 `"1"` 表示已消费（关掉一层，或该层拒绝关闭），返回 `"0"` 表示确实到底了，原生才让出这次返回。
- **顺带避开一个坑**：一开始想用 `WebView.canGoBack()` 判断，看起来更简单，但它会在 `history.back()` 生效前的异步窗口里误判为 `true`，导致用户按返回时退到一条已经没有层的记录上，表现是「按一次没反应」。这也是最终放弃 `canGoBack()`、改用 `__dmBackHandle()` 返回值的原因。
- **下载中保护**：更新包下载过程中，返回键与「×」都不会关掉弹窗，改为提示「正在下载更新包，请稍候」——避免下到一半被打断。`closeUpdateDialog()` 在 `updateCtx.downloading` 时返回 `false`，栈把它视为「已消费但不关闭」，因此这次返回不会退 App。
- **Web 侧入口缺失时的兜底**：`__dmBackHandle` 拿不到（旧缓存页面、`sw.js` 未更新）时，原生按「已消费」处理，宁可这次返回没反应，也不会把应用杀掉。

本轮改动（v1.44，首次打开点不动）：

- **根因是首屏一次同步跑完全部计算才交给浏览器绘制**。量化实测（1200 期、Chrome CPU 节流 6x 模拟手机）：升级后首次打开存在**单个 961ms 的长任务**，从页面开始解析就卡住，期间界面白屏、任何点击都不响应；空数据时只有 54ms，所以「只有老用户升级后第一次打开特别慢」。
- **为什么这么重**：`Predict.forecast` 一次要跑三遍六算法（主预测 + 单双蓝侧 + 单双红侧，每遍都含一次 LSTM 16 轮训练），单次冷跑 64ms（桌面）/ 337ms（6x）；`analyze` 里还会调 `Patterns.verify`，那是**逐期滚动回放的 O(n²) 嵌套扫描**（1201 期约 1120 次 `forecastItems`，每次内部再扫一遍全量），冷算 40ms / 6x 下近 300ms。另外 `init` 末尾 AI 模型就绪回调里又调了一次 `renderProbAndPrediction()`，把整条链路重跑一遍。
- **修改一：首屏拆拍**。`renderAll(defer)` 在首屏只画统计卡与趋势图（毫秒级），预测段用 `renderPredictionChunked()` 拆成 **结算 → 主分析 → 单双 → 终极6 → 渲染** 五拍，每拍之间 `setTimeout(0)` 让出主线程。为此把 `Predict.forecast` 的内部拆成可独立调用的 `analyzePart` / `parityPart` / `ultimatePart` / `commitForecast`。**效果：最长单次阻塞 961ms → 194ms，可点击时间 1017ms → 524ms（6x）；4x 下 663ms → 330ms。**
- **修改二：预测结果复用**。`Predict.forecast` 增加前置判断——「待校验期号等于当前记录条数」且「关注模式未变」时直接返回 `lastForecast`。以前每次 `renderAll`（启动、新数据、导入、切页）都无条件重算整套。**顺带修好一个真 bug**：`ultimateBoost` 原本每次 `forecast` 都递减一次，而重绘会被多次触发，导致「关注模式命中后加权 2 期」实际只生效不到 2 期；现在递减严格跟着「新的一期」走。
- **修改三：序列模式验证断点预置**。`Patterns.verify` 的累加器改成只增不改的五个计数器（`hit/total/skipped/baseSum/redSeen/validSeen`），可由 `build-temp/gen-pattern-baseline.js` 在构建期算好、固化成 `js/pattern-verify-baseline.js`（新增文件，1200 期断点）。运行时优先用预置断点，其次用上次存的 `localStorage` 断点（`datamonitor.verifySnap.v1`），都没有才全量回放。**首装不再跑那次 O(n²)，日常只补新增期（实测补 101 期从 40ms 降到 0.2ms）。增量结果与全量完全一致：720 期 / 命中 323 / 基线累计 367.76。**
- **修改四：LSTM 结果持久缓存**。三个模块（`predict` / `parity` / `ultimate`）的 LSTM 都只看序列最后 80 期、固定随机种子 → 结论确定且只依赖尾部。改为按尾部指纹存 `localStorage`，多槽（每个 8 格，红/蓝两侧与不同尾部互不踢掉）。重开 App 不必重训。
- **修改五：规律页改为进入时才渲染**。`renderPatterns()` 会触发上面那次 O(n²) 回放，而规律页首屏并不可见（默认在首页），`switchView('rules')` 本来就会重新渲染。首屏不再调用。
- **修改六：AI 就绪回调不再整页重绘**，改调 `renderPrediction()`，避免六算法连同样本外验证重跑一遍。
- **回滚了一处错误判断**：上一轮曾在 `predict.js` 加 `replayMode` / `setReplayMode`、在 `lanes.js` 把 `replay` 拆成 `replay` + `replayInner`，理由是「回放里嵌回放是 O(n³)」。实测否决——`Patterns.verify` 热缓存下仅 0.1ms，且加开关后 `analyze` 从 13.1ms 反而变 17.0ms。更重要的是它会让增量回放跳过「序列模式」那一路，而预置的 `LANE_BASELINE` 是按**带**序列模式算的，两段口径不一致会污染累加结果。已完整回滚。
- **`sw.js` 缓存名同步升到 `datamonitor-v1.44`**。

本轮改动（v1.43，蓝6读成1 + 命中率不更新）：

- **抓帧「蓝 6 被识别成 1」**：`GlyphShape.classify()` 末尾有一条兜底规则，只要「字形窄且实」（`aspect ≤ 0.42` 且 `fill ≥ 0.35`）就直接判 1，**完全不检查形状**。6 的环被左侧裁掉一截后（选区偏右，或与上一个数字粘连被切走一块），环不再闭合、宽高比从 0.64 掉到 0.32~0.40、`fill` 仍在 0.35 以上，正好落进这条规则。用真实字体量化验证：Arial Bold 左裁 40~55% 时稳定判 1，且该区间内真 1 反而不满足 `aspect ≤ 0.42`（宽体字体的 1 约 0.55~0.73），说明这条规则几乎只在误伤。**试过加形状守卫**（全高贯通 / 竖杆细 / 最宽处位置 / 左右墨量分布），但把真 1 与被裁的 0/8/3/2 点阵打印出来逐行对比后确认：这些统计量严重重叠（左右墨占比真 1 在 0.14~0.57 随字体浮动，残片在 0.27~0.43），任何阈值都会同时误伤真 1 或放过残片。**结论是这条规则本质在「信息不足时硬猜」，直接删除**。真 1 由 OCR 与模板匹配正常识别即可（1 是最不易读错的字形之一），这与 6/9 裁决的原则一致：证据不足时宁可这一帧不写，也不写错。
- **「实测命中率」不随记录更新**：`js/lanes.js` 的增量回放有一段 `INCREMENTAL_CAP = 120` 的截断，注释写着「超出改为分段」，**但分段从未实现**——`to = Math.min(recs.length, start + 120)` 直接截断。后果是预置基线（期 2207 / 1200 期）之后最多只补 120 期，此后的每一期都被静默丢弃。定量验证：库内 1501 期时明细仍停在 **1102 期、`replayN` 永远是 120**，命中率冻死不动。之所以平时看着「像在变」，是因为 120 期以内确实会动；一旦超了就彻底固定。另有一层让变化更不显眼：分母上千，单期翻转只挪 0.05 个百分点，四舍五入到 0.1% 常常看不出来。**修法**：直接改成全量重放会让每次打开都卡十几秒（实测 1200 期全量重放约 19 秒），故改为**持久基线折入**——把已回放部分的累加结果存进 `localStorage`（`datamonitor.laneSnap.v1`），下次只回放「之后新增的那几期」，代价 O(新增期数)、与历史总长无关；用「期数 + 末期时间戳」校验，换机/清数据/导入旧数据时自动失效重建。修复后实测：追加 10/50/150/300 期，`replayN` 分别为 10/40/30/100（只算新增），明细 n 累计到 1006/1039/1131/1264，与全量重放结果完全一致；单期开销从 16~19 秒降到约 160ms。
- **`sw.js` 缓存名同步升到 `datamonitor-v1.43`**。

本项目的历史版本（v1.42 及更早）改动见下方各段。

本轮改动（v1.42，趋势图空白 + 6/9 判别 + 终极6 排版）：

- **首页实时趋势长期使用后整块空白（真因是画布超出 WebView 纹理上限，不是没数据）**：`js/chart.js` 的画布宽度按 `PAD*2 + 列数*31 - GAP` 线性增长，600 期就是 CSS 18611px；真机 dpr 2.625~3 下像素宽会到 55833px、位图约 116MB。Android WebView 的画布是 Skia 贴图，宽度超过设备纹理上限（常见 8192 / 16384，个别实现硬限 65535）时**整块画布静默不绘制**——既没有图、也没有占位提示，看起来就像「无数据」。实测 1150 期时 `canvas.width = 44622`、CSS 宽 15418px，而 `getImageData` 统计的墨水像素在 400 / 600 / 900 / 1150 期完全相同（都是 76774），证明「确实画了，但落在视口外或贴图失败」。修法是把画布尺寸与记录总量解耦：新增 `MAX_DRAW_COLS = 96`（只画最近 96 列，更早的看「历史明细」）、`MAX_DPR = 2`、`MAX_PX_W = 8000`，并在超限时反算 dpr（`if (width*dpr > MAX_PX_W) dpr = Math.max(1, MAX_PX_W/width)`）。截断时在画布下方显示 `#chartNote`：「仅显示最近 96 列（更早的在「历史明细」）」，避免用户以为丢数据。
- **抓帧实拍「蓝 9」有概率识别成「6」**：6 与 9 是同一字形的上下翻转，OCR（ML Kit / Tesseract）与模板 IoU 都会互读错，只能靠几何结构判别。原 `GlyphShape.ringVerdict69()` 只看孔洞质心单阈值硬翻，有两个漏洞：① 约 9.2~9.4% 的样本检不出唯一环，旧逻辑在这些样本上完全采信 OCR、零纠错能力；② 切错字形时可能拿「别人的环」去翻正确的 OCR。改为**多证据加权投票**（`votes69`）：孔洞**外接框中心** `holeCyBox`（比质心稳定，不受环内像素分布影响）权重 2 + **环外笔画量** `massAbove/massBelow` 权重 2 + **顶/底 20% 横带墨迹跨度** `topBandW/botBandW` 权重 1；同侧合计 ≥2 且严格领先才动手，证据矛盾/不足一律返回 -1 交回 OCR 投票——**宁可这一帧不写，也不写错数字**。另加降权保护：模板明确指向「既不是 6 也不是 9」（`matchDigit` 非 6/9 且 `matchScore >= 0.72`）时证据 A 权重降到 1。`ScreenCaptureManager` 侧的覆盖条件同步加严，必须 `verdictStrength69(glyph, ring69) >= 2` 才允许翻。
- **终极6 预测标题旁边的字被挤到下一行**：360dp 下 `.u6-title` 会折成两行、徽标单独掉下去（卡片高 83px）。改为 flex 单行：`.u6-title { flex-wrap: nowrap }` + `.u6-title-text { flex: 0 0 auto }` + 徽标 `flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis`，右侧数值区 `min-width: 72px; flex: 0 0 auto`。修复后 360dp 标题行高 16px（单行）、卡片高 65px。极窄屏（≤340dp）改 `flex-direction: column` 上下排，徽标完整显示不裁切。
- **`sw.js` 缓存名同步升到 `datamonitor-v1.42`**。

本项目的历史版本（v1.41 及更早）改动见下方各段。

本轮改动（v1.41，悬浮窗比分 + 防被杀后台）：

- **悬浮窗加最新比分**：白色小字那一行（另一侧概率）右侧追加最新一期比分，形如 `蓝大 37.7%  6:9` —— **左边数字是蓝、右边数字是红**，两个数字用 `SpannableString` 各按自己的颜色上色并加粗，冒号与概率文字保持白色，同一行内并排不折行；没有比分（还没采到下一期）时只显示概率，不留空档。桌面小组件同步显示（RemoteViews 不能用 Spannable，拆成 `widget_score_blue` / `widget_score_red` 两个 TextView 分别着色，无数据时整行 `GONE`，组件 `minHeight` 由 56dp 调到 72dp）。
- **只开悬浮窗时进程没有任何前台优先级（这是被回收/闪退的主因）**：悬浮窗本身只是 WindowManager 浮层，不是前台组件；只开悬浮窗、不采集时进程就是个普通后台进程，系统内存一紧就最先被清掉。新增 `OverlayKeepAliveService`，挂 `IMPORTANCE_MIN` 常驻通知（通知栏里收起、不响铃不弹、点一下回本应用），让进程拿到前台服务优先级。只在「用户在前台点开启悬浮窗」这一瞬间启动（符合 Android 12+ 禁止后台拉起前台服务的限制），关掉悬浮窗立即结束。清单声明 `foregroundServiceType="specialUse"` + `FOREGROUND_SERVICE_SPECIAL_USE` 权限，Android 14 必需。
- **采集途中被回收后无法恢复**：`CaptureService` 原本返回 `START_NOT_STICKY`，被回收后彻底停机且用户无感。改为 `START_STICKY`，并把采集参数（选区、算法、endpoint、间隔）落盘到 `predict_capture_args`；服务因回收重建时 `intent` 是 null，从持久化里取回参数继续。注意 MediaProjection 的授权 token 是进程内的，进程被杀后仍需用户重新授权，此时会走 `initFromService` 失败分支如实告知，不会假装在采集。
- **后台每帧回传两张 base64 JPEG（内存压力主因）**：`emitPreviewPair` 每帧把两个选区的裁剪图压成 base64 传给 WebView，后台没人看却持续吃内存，是长时间后台运行 OOM 的常见来源。新增 `ScreenCapturePlugin.appVisible` 开关（`MainActivity` onResume/onPause 维护），后台直接不发预览图，只回传识别数据这类小对象。
- **`emit*` 静态桥没有异常保护**：采集线程调用 `notifyListeners` 时若 WebView 已销毁（后台久留被回收 / Activity 重建中）会抛异常，采集线程没人 catch 就直接崩进程，表现为「闪退」。统一收敛到 `safeNotify()`，先判 `getBridge() != null` 再整体 try/catch；`notifyPermissionResult` 的 `call.resolve` 同样加了保护。
- **`wm.addView` 抛 `BadTokenException`**：用户从系统设置关掉悬浮窗权限后 addView 会失败，原代码吞掉异常但留下半个 `root`，下次 `refresh` 再 addView 直接崩。改为失败即彻底清理所有视图引用并 `return`。
- **`runJs` 的 `getBridge()` 竞态**：原写法在 runnable 里二次调用 `act.getBridge()`，Activity 销毁过程中会 NPE 崩在浮层的点击处理里。改为先取到 bridge 局部变量再投递。

本轮改动（v1.40，徽标说明可点）：

- **手机点徽标弹说明**：`title` 属性在 Android WebView 里永远不显示（手机没有 hover），之前「未验证」的完整解释在手机上完全不可达。改为 `bindBadgeTip()` 绑点击：点 `六算法并行 · 未验证` / `六算法+规律 · 未验证` / `六算法 · 未验证` / `XGBoost · 未验证` 任一枚标弹出气泡（`position: fixed` + `getBoundingClientRect` 定位，避开预测卡的 `overflow: hidden`），再点一次、点空白处或滚动即收起；6 秒自动消失。徽标加虚线底衬暗示可点，桌面端 `title` 保留。
- **修好标题行折行**：360px 下 `六算法并行 · 未验证` 会被拆成两行、`· 未验证` 掉下去只剩一个「证」字。改为徽标 `white-space: nowrap` + `.forecast-head { flex-wrap: wrap }` + 右侧数字 `margin-left: auto`，让「实测 50.8% · 基线 50.0% · 997 期」整体换到第二行；360/390 下标题行高 35px（两行）、420 下 17px（单行），徽标始终单行。
- **`sw.js` 缓存名同步升到 `datamonitor-v1.40`**。

本轮改动（v1.39，口径统一）：

- **首页标题右侧**：原来显示的「规律强度」是各算法分布集中度与首位一致度的合成值，跟命中率无关，容易被读成「预测有多准」。改为 `实测 50.8% · 基线 50.0% · 997 期`。
- **三块预测卡上方新增统一口径声明**（`#forecastCaveat`）：一句话说清终极6 / 单双 / 大小三块共用同一组算法、这套算法在 997 期样本外回放里命中 50.8%、与随机基线 50.0% 只差 +0.8pp，差值在随机波动范围内、不算跑赢瞎猜。此前三块各报一个百分数，没人管它准不准。
- **徽标统一标「未验证」**：`六算法并行` / `六算法+规律` / `六算法` / `XGBoost` 全部加 `· 未验证`，避免把并行路数与模型名读成可靠性。
- **方法明细每张算法卡补实测命中率**（`实测 51.6%` 等，独立一行）：卡上那个 48% 是「给这一类的权重」，不是准确率，两者并排后才不会被误读。
- **准确率卡两条轨道补 50% 刻度线**（`.acc-mid`）：条长按真实比例画（50.8% 就画 50.8% 长），没有刻度线时 50.8% 与 50.0% 肉眼不可辨。
- **AI 页签改用模型自身指标**：此前误用六算法的 997 期数字，导致标题写「回测 46.9%」而卡片显示 50.8%。改为 46.9% vs 全猜多数类 54.1%（−7.2pp，等于没学到东西），并隐藏六路明细表（那是六算法的分项，不是模型的分项）。
- **修掉一处口径 bug**：`Lanes.replay()` 与 `gen-lane-baseline.js` 都把和局既计进 `validSide` 又计进 `redSide`，把「猜多数侧」虚抬到 54.3%。修正后真实值红 542 / 蓝 543 / 有效 1085 → 猜多数侧 **50.05%**，预置文件已重新生成。

本轮改动（v1.37，模型重训 + 指标诚实化）：

**训练数据**
- 新增 `tools/data/预测系统当天数据_2026-12-21.json`：639 期（期 1569–2207），期号连续无缺、`result` 与 red/blue 完全自洽、无重复、无异常标记。
- 与 `tools/data/预测系统备份_2026-12-15.json`（562 期，期 49–610）合并去重为 `tools/data/预测系统合计_2026-12-21.json`，共 1201 期（两段期号不重叠，无重复记录）。
- 训练样本（过滤序列）由 464 增至 **1004**。

**新增 `tools/train_final.py`**
- 与旧脚本共用 `train_ai_models.py` 的特征工程，保证与 App 端 80 列特征零偏差。
- 指标改为**滚动时间回测（walk-forward）**：每折只用历史训练、预测之后的期（步长 40 期、首折 300 期），比单次 80/20 划分更接近实盘；单次划分结果保留为 `val_split_acc` 供参考。
- 写入 `eval_method` / `val_forward_n` / `val_forward_folds` / `verdict` 字段。

**本轮回测结果（18 折 / 704 期）**

| 模型 | 命中率 | 多数类基线 | AUC | 召回 | 结论 |
|---|---|---|---|---|---|
| 大小（红大/蓝大） | 46.9% | 55.1% | 0.46 | 0.41 | 无信号，低于基线 |
| 蓝单双 | 51.6% | 47.2% | 0.53 | 0.55 | 微弱信号 |
| 红单双 | 50.4% | 49.9% | 0.50 | 0.61 | 无信号 |
| 终极6 | 92.9% | 94.0% | 0.47 | 0.00 | 无信号（准确率高是类别不平衡所致） |

**数据可预测性检验**（`build-temp/randomness_check.py`、`bias_reproducibility.py`）
- 相邻期方向无序列依赖：同向率 51.0%–51.3%，二项检验 p=0.51–0.71；滞后 1–15 期最强相关 |r| < 0.16。
- 红数字分布卡方 p=0.00006、蓝数字 p<0.00001，确实偏离均匀；但用旧备份统计的偏离方向在新样本中**不能稳定复现**（红数字跨样本同质性检验 p<0.0001），属于抽样波动而非可利用的固定偏差。
- 结论：当前数据不支持"用历史序列预测下一期"的做法，重训不会带来实质提升。

**设置页展示（`js/app.js` renderAIModelPanel）**
- 类别平衡的模型也显示「全猜多数类即 X%」基线；低于基线标注红色「无增益 · 不如直接猜多数类」，AUC < 0.53 标注「弱」。
- 终极6 沿用原有「识别力弱 + 猜中率 + 全猜否基线」的如实展示。

**校验**
- 特征口径：浏览器 `AIPredict.buildFeatureRow` 与 Python 训练脚本逐列比对 560 个单元格，0 偏差。
- 推理一致性：同一批特征行 Python 与 `js/xgb.js` 概率最大差 1.1e-16。
- 导入实测：模型包经 `AIPredict.importBundle` 导入成功，`isReady()` 为真、80 特征、预测输出正常、无页面报错。
- 干净前向测试（旧备份训练 → 今日 639 期测试）：四个模型命中率与基线差均在 ±2% 内、AUC 0.46–0.54，确认无预测力（`build-temp/forward_clean.json`）。
- 发布：TOS `mysoft/predict-update.zip`（sha256 `1c51ec4b…`）、`predict-update-arm64.zip`、`latest.json`（1.37/137）；OSS `mysoft/predict-v1.37.zip`（同 sha256）、`-arm64.zip`、`latest.json`。两端匿名下载哈希与本地一致，`no-cache` 与 CORS 正常。
- aapt 校验 versionCode 137 / 1.37；APK 内 `ai-models` 已为新模型（trainedAt 2026-12-21T07:01）。

**旧模型备份**：`build-temp/backup-slim_*.json`、`build-temp/backup-meta.json`（可直接覆盖回 `ai-models/` 回滚）。

上一版（v1.36，双通道分别发包 + OSS 旧用户更新）：
- 版本统一 136 / 1.36（build.gradle、package.json、sw.js、`APP_VERSION`、关于页、CHANGELOG、README），功能与 v1.35 相同（桌面悬浮窗/小组件、悬浮窗上一期命中红/绿、预测卡片扫光 0.25、赛博主题等）。
- 分别编译两次：源码默认 `'tos'` 编译 TOS 通道版；临时改 `UPDATE_PROVIDER = 'oss'` 编译 OSS 通道版后再恢复源码为 `'tos'`（并重新 `build-sync` + `cap sync` 让仓库资源与默认通道一致）。
- 发布：OSS 上传 `mysoft/predict-v1.36.zip`（OSS 通道版 APK 字节，sha256 `8d08b310…`）、`predict-v1.36-arm64.zip`、`latest.json`（1.36 / 136，url 指向 OSS，旧用户继续走 OSS）；TOS 上传 `mysoft/predict-update.zip`（TOS 通道版 APK 字节，sha256 `66b2783b…`，固定名覆盖；旧版本号命名的 `predict-v1.36.zip` 保留）、`mysoft/predict-update-arm64.zip`、`latest.json`（1.36 / 136，`url` 指向 `predict-update.zip`）。
- 验证：两端匿名下载安装包 sha256 与本地逐字节一致，下载包内 `UPDATE_PROVIDER` 分别为 `oss` / `tos`；清单 200、`no-cache`、CORS 头正常；Playwright 分别用两个通道版页面测试：同版本不弹窗且只请求各自通道清单，模拟 1.37 时正常弹「发现新版本」且下载 url 指向各自通道。aapt 校验 versionCode 136 / 1.36。

上一版（v1.35，检查更新切到火山引擎 TOS）：
- `js/app.js`：新增 `UPDATE_CHANNELS`（`tos` / `oss` 两套清单地址）与 `UPDATE_PROVIDER`（默认 `'tos'`），`UPDATE_MANIFEST_URL` 由所选通道生成；检查更新/每日自动检查/下载安装流程不变，下载地址取自清单 `url`。
- TOS 桶：`softprogram`，`cn-beijing`，公网域名 `https://softprogram.tos-cn-beijing.volces.com`，前缀 `mysoft/`，公共读；已用 TOS Python SDK 配置桶 CORS（来源 `*`、方法 `GET/HEAD`、请求头 `*`、暴露 `ETag/Content-Length/Content-Range/Accept-Ranges`）。
- 发布：TOS 上传 `mysoft/predict-v1.35.zip`、`mysoft/predict-v1.35-arm64.zip`、`mysoft/latest.json`（url 指向 TOS）；OSS 同步 v1.35 安装包与 latest.json（url 指向 OSS）供旧版用户平滑升级，升级后自动走 TOS。
- 验证：curl 确认 TOS 清单 200、`Access-Control-Allow-Origin: *`、`Cache-Control: no-cache`，安装包匿名下载 sha256 与本地一致；Playwright 模拟 TOS 清单返回 1.36，确认 App 只请求 TOS 清单并弹更新弹窗、下载调用 url 为 TOS 地址，无报错；离线 gradle 编译通过，aapt 校验 versionCode 135 / 1.35。版本统一 135 / 1.35。

上一版（v1.34，扫光增强 + OSS 发布）：
- `css/style.css`：`.forecast-box::after` 光带渐变中间色由 `rgba(255,255,255,.18)` 改为 `rgba(255,255,255,.25)`，注释同步。
- 版本统一 134 / 1.34（build.gradle、package.json、sw.js、`APP_VERSION`、关于页、CHANGELOG、README）。
- 验证：Playwright 取 `::after` 计算样式确认 `rgba(255,255,255,0.25)`、`forecast-sheen`、`0.7s`、`1` 次；aapt versionCode 134 / 1.34，APK 内 `www/css/style.css` 含 `.25`。
- OSS：`mysoft/predict-v1.34.zip`（sha256 `9afdb237…`）、`mysoft/predict-v1.34-arm64.zip`、`mysoft/latest.json`（1.34 / 134）均已上传，匿名下载哈希与本地一致。

上一版（v1.33，首页预测卡片扫光）：
- `css/style.css`：`.forecast-box` 增加 `position: relative; overflow: hidden`；新增 `::after` 光带（55% 宽、`linear-gradient(100deg, transparent, rgba(255,255,255,.18), transparent)`、`skewX(-20deg)`、`pointer-events:none`、z-index 5 覆盖在卡片上层但不拦截点击）；`.forecast-box.sheen-on::after` 播放 `forecast-sheen` 动画 0.7s / 1 次 / both，从左外划到右外后透明度归零；`prefers-reduced-motion: reduce` 下不播放。
- `js/app.js`：新增 `playForecastSheen` / `bindForecastSheen`；`init()` 末尾绑定，首次加载 80ms 后自动播放一次，点击 `#forecastBox` 任意处重新触发（先移除类并强制回流，连续点击可从头上播），760ms 后移除类；不阻止事件冒泡，页签/按钮点击不受影响；版本统一 133 / 1.33。
- 验证：Playwright 实测首次加载自动加 `sheen-on` 并播放 `forecast-sheen`（0.7s、1 次、峰值透明度 0.18、`pointer-events:none`）；动画结束自动清理；点击卡片可重触发、连续点击能从头重播；AI/算力页签切换正常；卡片内无元素溢出、页面无报错。离线 gradle 编译通过，aapt 校验 versionCode 133 / 1.33，APK 内 `www/` 资源含 `forecast-sheen` 与 `playForecastSheen`。未上传 OSS（仅本地包，供真机试用）。

本轮改动（v1.32，悬浮窗显示上一期命中）：
- `DesktopState` 新增 `K_LAST_RESULT`（`hit` / `miss` / `tie` / 空）与 `K_LAST_ACTUAL`（`红大` / `蓝大`），`saveForecast` 增加两个入参一并落盘到共享存储。
- `ScreenCapturePlugin.updateDesktopForecast` 接收 `lastResult`、`lastActual`（仅接受 hit/miss/tie，其余置空）并写入；`PredictOverlay` 新增 `lastView` 行：命中 `#FF3B30` 红字「上期命中 · 实际X大」、未中 `#2EE66B` 绿字「上期未中 · 实际X大」、和局绿色「上期和局」，无数据显示时 `GONE`，等待数据态同样隐藏。
- `js/app.js`：`pushDesktopForecast(f, source, hist)` 改为在命中历史构建之后调用，取 `hist[0]`（最近一次已结算期）判定命中/未中/和局并随预测一起推送；设置页「桌面显示」说明文案同步补充命中颜色说明；版本统一 132 / 1.32。
- 验证：Playwright mock 原生桥依次构造「无历史 → 命中 → 未中 → 和局」四个场景，推送的 `lastResult` / `lastActual` 与页面命中记录一致（hit/红大、miss/蓝大、tie），AI tab 推送字段正常，无页面报错；离线 gradle 编译通过，aapt 校验 versionCode 132 / 1.32，dex 中确认含「上期命中」「上期未中」「last_result」。
- 已上传 OSS：`mysoft/predict-v1.32.zip`（23,712,059B）、`mysoft/predict-v1.32-arm64.zip`（17,167,377B）、`mysoft/latest.json`（version 1.32 / versionCode 132）；匿名下载 sha256 与本地一致。

本轮改动（v1.31，实时悬浮窗与桌面小组件）：
- 原生新增 `DesktopState`（SharedPreferences `predict_desktop` 共享存储：开关、位置、最新倾向/概率/来源/时间）、`PredictOverlay`（TYPE_APPLICATION_OVERLAY 悬浮胶囊：深色圆角卡 + 倾向色描边，主行「红大/蓝大 xx.x%」、副行另一方概率与来源；可拖动并记忆坐标，轻点打开 App，× 关闭并置开关为关；仅在 开关开 && 有权限 && App 不在前台 时显示，回到 App 自动收起）。
- 原生新增 `PredictWidgetProvider`（AppWidgetProvider）+ `res/layout/widget_predict.xml`、`res/drawable/widget_bg.xml`、`res/xml/predict_widget_info.xml`；三行展示「预测系统 · 来源 / 红大 xx.x% / 蓝大 xx.x% · HH:mm」，无数据时显示「等待数据」，点击打开 App；`updatePeriodMillis=0`，仅在预测更新时由 `push()` 刷新。
- `ScreenCapturePlugin` 新增 4 个方法：`getDesktopStatus`（权限/开关/是否显示/小组件是否已添加）、`setOverlayEnabled`（无权限返回 needPermission）、`updateDesktopForecast`（写入共享存储并刷新悬浮窗 + 小组件）、`pinWidget`（Android 8+ requestPinAppWidget 一键添加）；`MainActivity` 维护当前实例并在 onResume/onPause 通知浮层前/后台状态，响应 `dm-desktop-overlay-closed` 事件同步开关。
- JS：`native.js` 暴露上述 4 个方法；`app.js` 在 `renderForecast` 末尾调用 `pushDesktopForecast`，把当前 tab（算力预测 / AI 预测）的倾向方向与概率（0-100 一位小数）推给原生，后台采集每来一期即刷新；设置页新增「桌面显示」面板（开关按钮 + 添加到桌面按钮 + 状态徽章），切到设置页与回到前台时刷新状态；版本统一 131 / 1.31。
- 验证：离线 gradle 编译通过，aapt 校验 versionCode 131 / 1.31、PredictWidgetProvider receiver、APPWIDGET_UPDATE intent-filter、appwidget-provider meta-data 与三个 widget 资源均已打入 APK；Playwright mock 原生桥验证：算力/AI tab 推送字段与页面显示一致、无权限点击引导授权、开启/关闭切换、添加到桌面、悬浮窗 × 关闭后状态同步、320px 无横向溢出、无页面报错。

本轮改动（v1.30，新增赛博朋克主题）：
- index.html：外观主题「界面模式」新增 `data-theme="cyber"` 的「赛博」按钮，浅色 / 深色 / 跟随系统三个原有入口保留。
- js/store.js `applyTheme()`：支持 cyber 模式，新增霓虹色板 cyberMap（红→#ff2d95、蓝→#00e5ff、紫→#a56bff、青→#39ff9e），原「主色调」四色选择在赛博下依然可用；meta theme-color 同步为 #060a16；settings.theme 注释补 cyber。
- css/style.css 末尾新增赛博覆盖层：替换 --bg/--panel/--panel-2/--text/--text-2/--line/--shadow/--grid-line/--chart-bg 及 --red/--blue/--green/--gold；body 用多层 radial + linear gradient 做霓虹光晕与网格（纯 background，不新增元素）；卡片/顶栏/控制条/底部导航改玻璃质感 + 霓虹描边；按钮改霓虹边框与发光、主按钮深色字配霓虹底；关键数字与标题加辉光；采集中动画改霓虹渐变；语义色、进度条、色点、开关、输入框、Toast 同步霓虹化。
- 严格不新增 / 不改动任何布局属性（尺寸、间距、定位、flex/grid、显示方式均沿用原规则），仅在 380px 以下微调 segmented 按钮字号与内边距，保证四个模式按钮不折行、不溢出。
- 验证：Playwright 对比浅色 / 赛博 / 深色三态配色取值，确认主题切换、主色调切换、reload 持久化均生效；同视图同滚动位置对比 20+ 关键元素几何，差异均在 1px 内（布局未变），导航 4 项 / 面板 18 个 / 按钮 25 个入口数量一致，无页面错误；420/360/280px 均无横向溢出。版本统一 130 / 1.30。

本轮改动（v1.29，AI 模型指标诚实展示）：
- 背景：用户导入的 u6 模型 val_acc 95.51% 看似很高，实为正例仅 22/444（4.95%）导致的虚高——全猜「不是」即得 95.05%，AUC 仅 0.30。实测该模型在验证集 93 期只报 3 次终极6、命中 2 次，识别力很弱。
- js/ai-predict.js modelInfo：新增 posRate / baseline（全猜否基线）/ imbalanced（正例占比<15%）/ recall / precision 字段。
- js/app.js renderAIModelPanel：不平衡模型改显示「猜中率（有真实 val_recall 用真值，否则依 AUC<0.5 且准确率≈基线判 ≈0%）+ AUC + 正例占比 + 全猜否基线」，并加「识别力弱」红色警示；css 加 .ai-model-row.warn / .am-warn 样式。
- tools/train_ai_models.py：验证时计算 tp/fp、召回率、精确率、全猜否基线并写入 meta（val_recall/val_precision/val_baseline），以后重训包带真实猜中率（已同步到 F://xgboost_train 副本）。
- 版本统一 129 / 1.29；Playwright 验证内置 u6 与导入包 u6 两种显示、截图确认；APK 拆包通过。

本轮改动（v1.28，命中记录字号微调与说明文字清理）：
- 预测结果记录整体字号恢复 10px、行高 1.7，`.fh-item` 强制单行不换行（`flex-wrap: nowrap` + `white-space: nowrap`）。
- 实际结果括号内的蓝/红数字包进 `.fh-score` 放大到 13px 并加粗，其余文字保持原字号。
- 删除预测模块底部「推测基于已发生样本…」整段说明文字及其 `.hint.forecast-note` 样式。
- 版本统一 128 / 1.28；Playwright 校验 390/360 宽度下命中记录单行显示、字号正确、说明文字已移除。

本轮改动（v1.27，每日自动检查更新与准确率字号）：
- **每天首次打开自动检查更新**：启动约 0.7 秒后静默拉取更新通道（默认火山 TOS）的 `latest.json` 与当前版本比对，有新版本弹出自定义更新弹窗（新版本号、当前版本、更新日期、更新说明、暂不更新/立即更新）；当天检查成功后在 `localStorage` 记下日期，同一天内再次打开不再请求、不再弹窗；从后台回到前台时同样受每日一次限制。浏览器预览环境点「立即更新」降级为新窗口打开下载链接。
- 关于页「检查更新」改用手动触发同一弹窗；下载中显示进度条，失败可重试。
- **预测准确率字号优化**：预测结果记录由 10px 放大到 12px，支持窄屏自动换行并使命中/未命中靠右对齐；下方「推测基于已发生样本…」说明由 11px 放大到 12.5px 并增加行距。
- 验证：Playwright 覆盖首次打开弹窗、关闭、当天重开不请求、跨天再次弹窗、立即更新、手动检查全流程；字体截图核对无溢出。

本轮改动（v1.26，大小预测卡片排版与进度条）：
- index.html：对决卡 `.duel-side` 内拆为 `.duel-head`（● 蓝大/红大）与 `.duel-pct`（大号百分比）。
- css/style.css：`.duel-grid` 改 `minmax(0,1fr)` 防列被内容撑开；`.duel-side` 加 `overflow:hidden`；百分比 `font-size: clamp(19px, 6.6vw, 26px)`；标题与倾向胶囊 nowrap 防折行。
- 进度条为空的原因：填充只配了 `.parity-side.blue/.red .ps-bar i` 的颜色，对决卡里 `<i>` 无背景色看起来像空条；补 `.duel-side.blue/.red .ps-bar i` 配色。
- 验证：Playwright 在 420/360/280px 三种宽度实测无横向溢出、数字均在卡片内、进度条填充色正确；版本统一 126 / 1.26。

本轮改动（v1.25，分块读取偏移修复）：
- `DataFilePlugin.readChunk`：新增 `numberArg()` 兼容 Number/String 解析 offset、limit（Capacitor 的 `getLong/getInt` 只接受 Long/Integer，JS 数字会落回默认值 0）；响应新增 `offset`（下一块起始位置）。
- `js/native.js` `readImportToken`：按原生回传的 offset 推进，若未前进立即拒绝并清理缓存；增加最大轮数/总大小兜底，杜绝无限循环。
- `js/app.js`：系统选择器读取失败的日志附带诊断摘录；版本统一 125 / 1.25。
- 验证：Node 回归测试 3 项（8 块拼装逐字一致、偏移不前进立即报错、旧原生有上限兜底）与 Playwright 端到端分享导入均通过；APK 拆包校验版本、新方法与资源一致。

本轮改动（v1.24，模型包导入修复）：
- 根因分析：`AI模型包-新数据2026-12-16.json` 本身合法（978,035 字节、UTF-8、无 BOM）。微信/QQ 接收文件默认在 `Android/data/com.tencent.mm/MicroMsg/Download/`，该目录对第三方 App 完全封闭（MANAGE_EXTERNAL_STORAGE 也不豁免）；系统选择器返回的 URI 在 openInputStream/openAssetFileDescriptor/openFileDescriptor/路径还原全部失败，应用内列表也无法列出。
- 新通道：`DataFilePlugin.acceptSharedFile()` + MainActivity 接收 ACTION_SEND / ACTION_VIEW，Manifest 增加 json/text/octet-stream 的分享与打开 intent-filter；JS 启动与 `dm-shared-file` 事件自动处理模型包/备份。
- 大文件分块：`readStorageFile` / `importFile` / `acceptSharedFile` 均把文件写入应用 `cache/import-cache` 并返回 token；JS 通过 `readChunk`（Base64，128KB/块）拼装 UTF-8 文本，规避 WebView WebMessage 大消息限制。
- 失败引导：受保护目录返回 `PROTECTED_DIR::`；弹层提示与设置页说明更新为「在微信里打开文件 → 右上角… → 用其他应用打开 → 预测系统」，或先保存到手机再刷新列表。

本轮改动（v1.23，关于页图标）：
- index.html：`.about-logo` 内的占位 SVG 替换为 `<img src="icons/icon-192.png">`。
- css/style.css：`.about-logo` 改为 72px 圆角容器、透明底 + 轻投影，图片 `object-fit: cover` 铺满。
- 同步升级版本号到 123 / 1.23（build.gradle、package.json、sw.js、APP_VERSION、关于页、更新记录）。

本轮改动（v1.22，导入修复）：
- **根因**：系统文件选择器（ACTION_OPEN_DOCUMENT）返回的 URI 多来自微信/QQ/网盘等第三方 provider 或受限 file://，在目标机上 openInputStream / openFileDescriptor 都拿不到流（v1.19 的多层回退全失败），只靠 URI 无法读取。
- **新通道（应用内本机文件列表）**：申请 `MANAGE_EXTERNAL_STORAGE`（「所有文件访问」）；`DataFilePlugin` 新增 `hasAllFilesAccess / requestAllFilesAccess / listStorageFiles / readStorageFile` —— 扫描 Download、Documents、tencent/MicroMsg/Download、QQfile_recv、WeiXin、Android/data/com.tencent.mm 等目录里的 .json/.csv，按「像模型包 / 最近修改」排序；前端弹层列出文件，点击后按绝对路径 `FileInputStream` 直接读取，完全不经第三方 provider。
- **自动兜底**：点「导入模型包」（及导入备份）时——已授权 → 直接弹应用内文件列表；未授权 → 先走系统选择器，若读不到自动提示开启「所有文件访问」，返回后自动弹文件列表（弹层内仍保留「系统文件选择」按钮可随时切回）。
- **原生读取增强**：`openUriStream` 增加 openAssetFileDescriptor 通道；失败时把每层异常/authority 写入 logcat 并以 `UNREADABLE::来源::诊断` 返回，前端记录到操作日志；支持 ClipData 取 URI。
- 版本统一 122/1.22；Playwright 模拟原生验证：授权→列表→点选读取 全链路通过，未授权→系统选择器失败→引导授权 触发正确；截图确认弹层样式。

上一轮改动（v1.21，预测顺序修正）：
- **展示顺序**：预测模块（算力预测 / AI 预测两套 tab 共用）从上到下改为：终极6预测 → 单双预测 → 大小预测 → 预测准确率；六算法明细卡保留在准确率卡之后（AI tab 仍隐藏）。
- **准确率与命中记录一体**：原 `.focus-zone` 拆开，`预测准确率` 与 `预测命中记录` 合并进 `.acc-group` 同一张卡片，准确率仪表在上、命中明细在下，中间用虚线分隔；准确率与记录仍由 `renderForecast` 按当前 tab（算力/AI）分别结算。
- **小修**：大小对决的「蓝大 / 红大」加 `white-space: nowrap`，不再被挤成两行。
- 版本统一 121/1.21（build.gradle + package.json + sw.js + app.js APP_VERSION + 关于页）；补充 v1.20、v1.21 更新记录。

上一轮改动（v1.20，首页与焦点区改版）：
- **导航改名**：底部「监测」→「首页」，图标由四宫格换为房子轮廓（data-view=monitor 不变）。
- **焦点区**：大小对决卡从预测模块中下部移到 tab 正下方，蓝大 VS 红大三列对决，胜出方（倾向）描边发光 + 数字放大到 28px，非胜出方降透明度；顶栏「倾向 X」改为实色胶囊。准确率升级为仪表卡：34px 大号读数 + 命中率进度条（绿→红渐变，按 rate 动态设宽）+ 命中期数，与大小对决同置顶部，输入 CTA 一眼可读。两套 tab（算力/AI）共用同一焦点区、自动切换数据。
- HTML 结构重组保留全部 JS 依赖 id/class；新增 CSS 只用于 `#forecastPick`/`.duel-*`/`.acc-*`，深浅色主题均验证通过；Playwright 截图确认两主题渲染正常。
- 版本统一 120/1.20（build.gradle + package.json + sw.js + app.js APP_VERSION）。

上一轮改动（v1.19，模型导入修复）：
- **修复「无法读取所选文件」**：根因是系统文件选择器返回的 `content://` uri 调 `openInputStream()` 返回 null（多见于从微信/QQ/第三方文件管理器打开的文件，uri 只实现了 `openFileDescriptor`、或临时授权被回收）。`DataFilePlugin.java`：intent 增加 `FLAG_GRANT_READ_URI_PERMISSION|FLAG_GRANT_PERSISTABLE_URI_PERMISSION`；拿 uri 后先 `takePersistableUriPermission`；新增 `openUriStream()` 多层回退（openInputStream → openFileDescriptor → MediaStore `_data` 路径 → uri.getPath），任一层拿到流即可，全部失败时给出「先用其他应用打开→保存到本地」的明确指引。前端不变。

上一轮改动（v1.18，6/9 识别修复 + 运行态按钮 + 记录两行）：
- **蓝 6 不再误识别成 9**：6 与 9 是同一字形的上下翻转，OCR 与模板 IoU 都会把真 6 读成 9（旧的「模板推翻 OCR」规则只看 IoU、不看环位，且当初是为修「9 点被读成 6」加的）。新增 `GlyphShape.ringVerdict69()`，用闭合环位置做 6/9 硬裁决——环偏下(cy≥0.60)=6、偏上(cy≤0.40)=9，中间区或证据不足返回 -1；在 `ScreenCaptureManager.recognizeDigit()` 里把它提到模板推翻之前，并禁止模板再插手 6↔9 互翻，删掉旧的、要求模板赞同的环位规则。单测 10/10 通过（新增 5 个 6/9 场景）。
- **采集中开始按钮高亮 + 运行中图标**：`renderStatus()` 在 running 时给开始按钮加 `.is-running`：橙红渐变底 + 发光呼吸动画，图标由播放三角切换为三条竖条脉冲图标，文案变「采集中」，disabled 不再压暗；`index.html` 放两套图标/文案，`css/style.css` 控制显隐与动画（支持 reduced-motion）。
- **抓帧识别记录只展示两行**：逐帧判定记录上限由 12 条改为 2 条（`js/capture.js`、`js/app.js` 两处），容器高度自适应，只显示最新两条。

上一版改动（v1.17，逐帧判定记录去无效）：
- **需复核/本帧未写入也不再展示**：采集引擎的「逐帧判定记录」原先每次识别失败都写一条「需复核 · 本帧未写入」（原生模式，`js/app.js`）或「识别失败 · 保留基准图」（Web 原型，`js/capture.js`），同样挤占 12 条上限。现失败帧只累加「识别失败」计数，不再写入时间线；与 v1.16 已去除的无变化帧一起，时间线只保留识别成功并已保存的记录。

上一版改动（v1.16，逐帧判定记录精简）：
- **无变化帧不再写入时间线**：采集引擎的「逐帧判定记录」原先每帧都写一条，画面无变化的帧也以「画面无变化 · 跳过」入列，挤占 12 条上限、把真正有变化的识别记录顶掉。现无变化帧只累加「无变化跳过」计数，不再写入时间线；Web 版（`js/capture.js`）与原生模式（`js/app.js`）两处同步，时间线只保留识别成功/失败这类有变化的判定。

更上一版改动（v1.15，就绪提示与样本数修复）：
- **「AI 模型尚未就绪」不再残留**：模型异步加载期间首页会显示「正在加载…」警告条，但就绪后没有代码把它收起，导致设置页 4 个模型全部「已加载」时首页警告条仍挂着。现每次渲染预测面板先 `aiNotice.hidden = true`，仅当 AI 确实不可用时才显示提示。
- **大小样本 0 → 464**：`train_ai_models.py` 里 size 模型（复用用户已训练模型）那段漏填 `samples`，其余三个模型都有 464。现补上 `samples: 464`（过滤后红蓝大 465 期去掉末期的实际数），训练脚本同步修正，重训后一致。

更上一版改动（v1.14，AI tab 界面优化）：
- **去掉重复的方法明细**：AI 预测 tab 下原本在大小/单双/终极6 上方还列 4 张「XGBoost xx%」方法卡（与下方内容重复），现隐藏 `#forecastMethods`，只在算力预测 tab 显示六算法明细。
- **高频数字恢复显示**：AI 预测的 `predBlue/predRed` 原本写死 `count:0`，导致大小预测里恒显示「高频数字 —」。现改为两个 tab 都从最近 30 期红蓝记录现算高频数字（与算力预测同款 `Math.pow(1.04,d)` 加权），验证样本算出蓝 8 / 红 6。
- **「已加载」不再换行**：设置页 AI 模型行改为顶部对齐、徽章 `white-space:nowrap` + `flex:0 0 auto`，左侧信息 `flex:1;min-width:0;overflow-wrap:anywhere`，长文本换行不再把「已加载」挤到下一行。

上一版改动（v1.13，XGBoost AI 预测）：
- **模型与口径**：用 `F:\xgboost_train\预测系统备份_2026-12-15.json`（562 期）训练 4 个二分类模型——大小（红大/蓝大，复用用户已训练模型，验证准确率 66.4%）、终极6（验证 90.3% 但 AUC 仅 0.54，正例仅 6%，几乎无区分力）、蓝单双（AUC 0.55）、红单双（AUC 0.46，接近随机）。特征 80 列，训练与推理统一口径：按 time 升序 → 过滤 result 非 redBig/blueBig 的期 → 在过滤序列上算滞后 1/2/3/5/10/20 与滚动 3/5/10/20 统计（std 为样本标准差 ddof=1）→ NaN 填 0。训练脚本 `F:\xgboost_train\train_ai_models.py` 可一键重训并导出 App 所需 slim 模型。
- **离线推理**：新增 `js/xgb.js`（纯 JS 遍历树 + sigmoid，与 xgboost binary:logistic 一致）与 `js/ai-predict.js`（特征工程 + 4 模型调度 + 独立命中结算）。模型精简为紧凑树结构（`ai-models/slim_*.json`，合计约 824KB），打包进 App，不联网、不依赖电脑。
- **交叉验证**：JS 特征工程对最后期 80/80 特征与 Python 逐值一致（最大差 0）；JS 推理对 3 个模型概率与 xgboost 预测标签一致；逐期喂 56 期结算命中 32 期（57.1%），和局不计入命中；模型导入导出往返正常。
- **首页 tab**：`forecastBox` 顶部新增「算力预测 / AI 预测」切换；AI 预测复用原有终极6横幅、单双、大小、六方法明细、准确率、命中历史同一套 DOM，仅切数据源与徽章文案。两套预测各自独立 `settle/forecast`，每来一期同时喂给两边，切换 tab 不丢结算。AI 未就绪时提示原因并回退显示算力预测。
- **模型可更新**：设置页新增「AI 模型（XGBoost）」区，列出 4 个模型样本数/验证准确率/AUC/加载状态，支持导入模型包 JSON、导出当前模型、恢复内置，均无需重装 App。
- 打包校验：versionCode 113 / versionName 1.13，`assets/public/js/xgb.js`、`ai-predict.js`、`ai-models/` 五个文件均已进包。

上一轮改动（v1.12）：
- **修复蓝 0 偶发识别成 9**：根因在 `GlyphShape.classify()` 的判定顺序——模板匹配（0/6/9）先于「居中大环判 0」执行。0 的环只要被抗锯齿/膨胀算法裁得稍偏上（`holeCy` < 0.44）且面积占比不小，模板 9 的 IoU 就会超过 0，直接把 0 判成 9；`recognizeDigit()` 末尾「模板推翻 OCR」规则又会把已经读对的 0 拉向 9。
  - **改法**：① 在 `GlyphShape.classify()` 里把「大而居中的闭合环 = 0」提到模板之前（环占比 ≥0.20、`holeCx`∈[0.24,0.76]、`holeCy`∈[0.38,0.62]，置信 84），命中即定 0；② 模板说 0/6/9 时必须环位置支持（0 环居中、9 环偏上、6 环偏下），不一致就不采信模板，避免把偏上的 9 拉成 0；③ 在 `recognizeDigit()` 增加「居中大环推翻 OCR 9/6→0」硬规则，并禁止模板在居中大环命中时把 0 改成 9/6。
  - 用真实 `GlyphShape.classify()` 字节码反射跑合成字形，6/6 通过：0 环偏上(0.40)+模板说 9 → 0；真 9(环 0.33) → 9；真 6(环 0.70) → 6；双环 → 8，无回归。
- **修复画面没变化却重复识别并保存**：三个叠加原因——① dHash 阈值 `dist > 2`（64 位差 3 位就算变化）对截图压缩/抗锯齿抖动太敏感；② 识别失败时基准停在上一张成功的图上，下一帧同样的失败画面又被判「有变化」，反复识别；③ 任一边变化就双边联动识别，识别成功即无条件 `onData` 保存，没有防重复兜底。
  - **改法**：① 阈值放宽到 `dist >= 5`；② 识别失败也把基准推进到当前画面，并用 `lastFailHash` 跳过对同一失败画面的重复识别；③ 增加 `lastSavedHash`——保存前比对两边画面指纹，与上一期写入时那帧完全一致（各差 ≤2 位）就跳过保存。用画面指纹而非数字判断，所以连续两期真开出相同数字（画面经历过变化）仍会正常记录。
  - 用真实 `hamming()` 字节码反射验证阈值与去重逻辑，4/4 通过。
- 重新打包 universal + arm64 两个 APK，已校验 versionCode 112 / versionName 1.12、`assets/public` 为新前端、dex 含新判定代码。

上一轮改动（v1.11）：
- **修复闪退根因（倒计时第 1 秒闪退）**：Capacitor 的插件方法跑在后台 `CapacitorPlugins` 线程（`Bridge.handlerThread`），不是主线程。v1.10 的 `CountdownOverlay` 在这个后台线程里 `WindowManager.addView()`，窗口的 `ViewRootImpl` 就绑到了后台线程；1 秒后倒计时刷新走的是主线程 `Handler` 的 `numView.setText()`，触发 `ViewRootImpl.checkThread()` 抛 `CalledFromWrongThreadException`，主线程未捕获异常 → 进程崩溃，悬浮窗随进程一起消失。表面现象就是「倒数刚显示 1 秒，倒计时关了、软件闪退」。采集中点选区同样走 `selectRegion()` 创建浮层，所以也会闪退。
- **改法**：`CountdownOverlay` 重写为全主线程操作——视图创建、`addView`、每秒 `setText`、`removeViewImmediate` 全部在 `Looper.getMainLooper()` 的 `Handler` 上执行，`show()` 可从任意线程调用（内部 post 到主线程）；每个窗口操作都包了 `try/catch`，`dismiss()` 幂等且带 `dismissed` 标志，绝不会把应用带崩。
- **加固选区工作线程**：`ScreenCapturePlugin.selectRegion()` 的 `region-grab` 线程整段包 `try/catch(Throwable)`，任何异常都通过 `rejectOnUi()` 回到主线程 reject 插件调用并提示原因，不再让未捕获异常杀掉进程；Activity 为空/已销毁时也走安全分支，不再 NPE。
- **加固抓帧与并发**：`ScreenCaptureManager.grabFrame()` 加 `grabLock` 串行化，采集轮询线程和选区抓帧线程不会同时消费同一个 `ImageReader`（采集中点选区先停服务、残余的一轮 tick 与选区抓帧并发是另一个潜在崩溃点）；`imageToBitmap()` 加 `try/catch`，转换失败只返回 null 并记录 `lastError`。
- **授权状态同步**：`nativeSelectRegion()` / `nativeStart()` 在 `ensureNativePermission()` 之前先调一次 `Native.getStatus()` 同步原生真实状态，避免采集中停服务后系统收回投影、JS 仍缓存 `ready=true` 导致选区/启动被拒。
- 重新打包 universal + arm64 两个 APK，已校验 versionCode 111 / versionName 1.11、`assets/public` 为新前端、dex 含新异常处理代码。

上一轮改动（v1.10）：
- **选区倒计时浮层（`CountdownOverlay.java`）**：点「选区」后，在屏幕顶部居中显示一个金边圆角胶囊「6 秒后抓屏 · 别切回本软件」，每秒减 1，到点自动移除并抓帧。窗口用 `TYPE_APPLICATION_OVERLAY`，带 `FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCHABLE`，既不抢焦点也不拦截触摸，用户仍能操作目标软件；`lp.y = 状态栏高度 + 10dp` 避开刘海。抓帧前主动 `dismiss()`，并在 `finally` 里兜底，任何退出路径都不留浮层。
- **权限**：新增 `SYSTEM_ALERT_WINDOW`（「显示在其他应用上层」）。该权限只能由用户在系统设置里手动授予，未授予时 `CountdownOverlay.show()` 返回 null，选区流程照常进行、不阻断，只是看不到倒数。
- **设置页**：新增「倒计时浮层」行，显示已开启/未开启，未开启时给「去开启」按钮（跳 `ACTION_MANAGE_OVERLAY_PERMISSION`）；点「选区」的提示语在未授权时追加「（未开「显示在其他应用上层」，看不到倒数）」。
- **插件方法**：新增 `getOverlayStatus() → {granted}`、`openOverlaySettings()`；`native.js` 同步包装并导出。
- 未选状态栏常驻图标方案：Android 状态栏（刘海区域）只能放图标不能放自定义文字，所以倒计时用悬浮窗实现。
- 顺手修正两处过时文案：设置页「选区记忆」与帮助第 1 步仍写着「以后点选区直接沿用、不用重框」（v1.07 起已改为每次带旧坐标重框）。

上一轮改动（v1.09）：
- **修复选区抓帧概率性黑屏**：根因是 `ImageReader` 容量只有 2（`maxImages=2`），而 `VirtualDisplay` 在授权那一刻就被 `CaptureService` 建好并持续投帧，选区抓帧却要等 `delayMs`（6 秒）才发生。这 6 秒没人消费 → 队列满 → producer 阻塞，队列里始终是**最早入队的两帧**（授权弹窗关闭、App 切换动画期间的画面）。`acquireLatestImage()` 拿到的「最新一帧」其实是几秒前那帧，若恰好是过渡黑帧，就表现为「明明已经切到目标软件，截出来却是黑的」。
- **改法**：`ScreenCaptureManager.grabFrame(boolean fresh)` 新增严格模式。`fresh=true` 时先 `drainFrames()` 把积压帧全部取出释放（producer 随即提交新帧）→ 等 180/240ms → `acquireOne()` 取真正当前帧；用 `isNearlyBlack()`（平均亮度 <6 **且** 峰值 <24，避免误杀深色主题）判定，全黑则整轮重试 3 次。
- **取不到就明确报错**：仍为黑则返回 null 并置 `lastGrabWasBlack`，插件 reject「抓到全黑画面：目标应用可能禁止截屏（FLAG_SECURE），或屏幕正在切换；请停在目标页面稍等 1 秒再点选区」，不再把黑图丢给用户去框。采集循环仍走 `grabFrame()`（非严格模式），行为与耗时不变。
- **提示语改准确**：选区 toast 改为「请切到目标软件并停留 6 秒（到点自动抓屏，别切回本软件）」——抓的是 6 秒到点那一瞬间的屏幕，中途切回本软件会截到本软件自己。

上一轮改动（v1.08）：
- **采集中点「选区」自动停止**：三个入口（首页选区按钮、右键菜单、设置页「重新框选」）原来是「`Engine.isRunning()` 就弹提示拦住」，现在改为先停止采集再进选区。原生模式下用 `Native.isCapturing()` / `Native.stopCapture()` 判断与停止（原来用 `Engine.isRunning()` 在原生模式判断不准），模拟模式走 `Engine.stop()`。停止成功后继续走 `requestPermission → selectRegion`，并 toast 告知「已自动停止采集」。
- 端到端测试 `build-temp/test-auto-stop.js`：采集中点选区调用序列为 `stopCapture → selectRegion`，采集状态转 false，无 JS 报错。
- 其余与 v1.07 一致（选区每次重新授权并带旧坐标框选；开始按钮按记忆/授权状态分支）。

上一轮改动（v1.07）：
- **点「选区」每次都重新授权 + 抓帧框选**：取消 v1.05/v1.06 的「有记忆就点一下直接沿用」，现在点选区一律走系统授权 → 抓帧 → 全屏框选；旧坐标作为 `initialRect` 传给 `RegionSelectActivity`，作为默认框摆在旧位置，确认/微调后覆盖。完成提示改为「已框好并记住；点开始可直接采集」。
- **点「开始」按状态分支**：无记忆（未框选）→ 不采集，先引导去点选区；有记忆但无授权 → 先 `requestPermission()` 再 `startCapture()`；已有授权 → 直接 `startCapture()`，不弹授权框。逻辑落在 `nativeSelectRegion()` / `nativeStart()` + `btnStart` 绑定的 `!Capture.hasRegion()` 分支。
- 端到端测试 `build-temp/test-select-revert.js` 四场景全过：点选区=授权+带坐标框选、开始无授权=授权+采集、开始有授权=直接采集、开始无记忆=先选区。

上一轮改动（v1.06）：
- **重启后点「开始」自动补授权**：MediaProjection 授权随 App 进程消亡而失效，但双选区坐标还在，旧逻辑直接带着选区调 `startCapture()` 就被插件以「尚未获得屏幕采集权限」拒绝。现在 `ensureNativePermission()` 在 `nativeStart()` 与「选区」入口统一挡一层：未授权先 `requestPermission()` 弹系统授权框，拿到结果后再启动采集服务。
- **启动同步就绪状态**：`restoreRegions()` 现在无论有没有本地记忆都会调一次 `getStatus()`，JS 侧 `ready` 与实际 MediaProjection 状态一致；点「选区」沿用旧框时也会先补授权。
- 模拟真机重启的端到端测试：重启后首次 `getStatus()` 返回 `ready:false`，点「开始」的调用序列为 `requestPermission → startCapture`，状态变「采集中」；先点「选区」再点「开始」同样正常，无 JS 报错。

上一轮改动（v1.05）：
- **选区坐标持久化（双保险）**：前端把 `{blue:{x,y,w,h}, red:{x,y,w,h}}` 写进 `settings.regions`（localStorage）；原生 `ScreenCapturePlugin` 同时把 `"x,y,w,h;x,y,w,h"` 写进 `SharedPreferences(predict_regions)`。`getStatus()` 回传 `region`，所以即使 WebView 数据被清空也能从原生侧恢复。
- **首页点「选区」直接沿用**：`restoreRegions()` 在启动时把记忆装回 `nativeDiag.regions`，「选区」按钮显示已配置、采集引擎徽标变「已就绪」；点击不再走 6 秒抓帧授权流程，直接可用，点「开始」即可采集。
- **重框时带默认框**：长按「选区」（或右键 / 设置页「重新框选」）仍会进系统级选区界面，但 `native.js` 把旧坐标作为 `initialRect` 传给插件，插件再放进 `EXTRA_INITIAL_RECT`；`RegionSelectActivity.onLayout()` 用 `loadInitialRect()` 把两个框还原到旧位置，顶部提示「已载入上次选区，直接确认即可」，微调后确认即覆盖记忆。
- **可清除**：设置页新增「选区记忆」行，显示当前坐标并提供「重新框选」「清除记忆」两个按钮；帮助弹窗与「真机使用流程」补了对应说明。选区弹层的「清除」按钮也会清掉双选区记忆。
- 修正 `native.js` 插件包装：原来 `selectRegion` 固定传 `{}`，会把 `delayMs`/`initialRect` 丢掉。

上一轮改动（v1.04）：
- **关注模式参与终极6 预测**：规律页「关注模式」里添加的三位码（如 `996`），末位是 6 时才参与终极6。只要「最近两期」分别满足前两位（口径与原来一致：该期红蓝中至少出现这个数字），就触发加权，并**连续生效两期（本期 + 下一期）**：终极6 概率 = `0.5 × 六算法综合 pAlgo + 0.5 × 规律侧`（规律侧按「断言会出终极6」计满，即 100%）。等价的说法就是「规律占 50% 权重，其余六路算法合计 50%」。
- **状态持久化**：剩余期数存在 `state.prediction.ultimateBoost = {left, code}`，由 `Predict.forecast()` 逐期递减；和局沿用缓存预测时不递减。实现在 `ultimate.js` 的 `customBoost()`，`forecast(records, opts)` 新增 `customRules / boostLeft / boostCode` 三个可选参数，不传时行为与旧版完全一致。
- **界面**：终极6 横幅多一行「关注模式 996 命中 · 规律 50% + 六算法 50% · 第 1/2 期」，有历史样本时补一行「同形态历史 n 次 · 终极6 u 次（r%）」；规律页 chip 末位为 6 时左侧描金边，当前命中时整枚变金色（悬浮有提示）；规律页说明补了「参与预测」一段。
- **历史明细标题不再被挤成两行**：工具栏（筛选 + 导出备份 + 导入数据 + 清空）四项并排会把「历史明细」压到 55px、四个字竖排成两行。改为标题独占第一行、工具整行换到第二行（`.panel-head.history-head`）。
- **屏幕常亮收紧为「仅采集期间」**：移除 `MainActivity` 的窗口级 `FLAG_KEEP_SCREEN_ON`，只保留采集服务里的屏幕级唤醒锁；保活模式与选区参数失败的早退路径补 `releaseScreenOn()`。

上一轮改动（v1.03）：
- **大小预测删掉「六路」那一行**：双栏只留「方向 + 概率 + 进度条 + 高频数字」。
- **单双预测的「六路」换成最近六期单双**：原来那行是六条算法各自判 单/双 的结论缩写（「六路：单双双…」），既不好读也不代表真实走势，已删除；改为 **蓝最近六期 / 红最近六期** 的单双（0/2/4/6/8=双、1/3/5/7/9=单），左旧右新、最新一格描边高亮，随采集实时刷新（`recentParity()` 每次用当前 records 现算，不读缓存；异常/越界期自动跳过）。

本轮改动（v1.02）：
- **趋势图：终极6 归入红圈**。它只是「红圈里多一个 6 字样」，不是第三种颜色。排布只看红/蓝两种颜色（`kindOf()` 把 ultimate6 归一为 redBig），所以 红 / 终极6 / 红 仍算同一段连续、在同一列往下叠，不会把一段红切成几截；只有画圈时才区分——终极6 用红圈 + 中央写一个 6（和局绿线压在圈上时先给 6 描一道底色，免得被盖住）。图例同步改成「红圈带 6」的小图标 + 悬浮说明。压测 `红红 + 4 个终极6 + 红红 + 终极6` 的 10 连红：6 格竖排 + 4 格底行横展，全程同一段。
- **大小预测换样式**。原来那块左边一个大方块「红大 50.0%」、右边又列一遍「红大 50.0%」的进度条，同一个数字出现两次。改为与「单双预测」完全一致的双栏模板：左蓝右红，每栏「方向 + 概率 + 进度条 + 高频数字 + 六路结论」，概率每组只出现一次；标题右侧只留「倾向 红大/蓝大」小胶囊（不写数字）。
- **位置**：大小预测模块移到预测准确率正上方（六算法明细卡片之后、准确率行之前）。
- 顺手：图例变长会把「实时趋势」标题挤成两行 → 图例精简 + 标题禁止换行；「高频数字」样本不足时显示「—」，不再显示假的 0；`sw.js` 离线缓存补齐 parity/ultimate/celebrate/fire/predict 等脚本并升到 v1.02，避免浏览器预览读到旧缓存。

本轮补丁（9 误读为 6，同属 1.01）：
- **根因一：环位置判反了**。数字 9 是 6 的上下翻转 —— **9 的闭合环在上半、6 的环在下半**，而代码写的是「环偏上 → 6、环偏下 → 9」，正好反了。真机「9点」抓帧实测：环质心 `cy=0.33`（明显偏上）、环面积占字框 0.175、模板相似度 `9=0.80 / 6=0.52`，旧规则只因「环偏上」就判成 6。
- **根因二：结构证据没机会开口**。原先只有「整块 OCR 与单字 OCR 打架」时才让字形判读投票；两者都读成 6（同一张图的两条 OCR 路径，误读同源）时直接采信 6，字形判读连上场机会都没有。
- **修法 1（判读纠正）**：9 偏低、6 偏高全部反过来；单环时先看模板（模板明确是 0/6/9 就采模板，环只作佐证），再看环位置（偏上 9 / 偏下 6，置信 72 仅作旁证，不足以覆写 OCR）。
- **修法 2（结构可否决 OCR）**：新增三条「硬证据覆盖」——① 模板里最佳数字比 OCR 给出的数字明显更像（领先 ≥0.10 且最佳 ≥0.70，本例 9 比 6 高 0.28）；② 6/9 的环位置极端反了（`cy<0.40` 判 9、`cy>0.60` 判 6，且模板不反对）；③ 出现两个闭合环而 OCR 给的是 1/2/4/5/7（这些数字不可能有两个环）→ 判 8。识别的 `detectNote` 会写明「字形模板推翻OCR(6→9)」这类来源，方便真机复核。
- **顺带修掉一个隐患**：亮字深底时，反极性的那一路会把数字周围一圈背景当成墨迹，围出一个「假环（环里正是数字）」→ 被判成「居中大环 = 0」。现在判环前先要求笔画占比 `fill ≥ 0.28`（真数字 0.4~0.65，光晕环只有 0.1~0.2）。另外 4 的三角孔也是环，模板 0/4 咬得很近时不硬判成 0。
- 验证：用这张真机截图的「9点」抓帧跑 GlyphShape 的 JS 复刻，旧规则输出 6、新规则输出 9（置信 78，模板 9 相似度 0.80、次佳差 0.13）；合成粗体 0~9 全部判对（4 在模板分不清时选择「不给意见」，交回 OCR）。

屏幕常亮（v1.02 引入，**v1.03 收紧为「仅采集期间」**）：
- **只有采集中才常亮**：点「开始」后 `CaptureService` 持一把 `SCREEN_BRIGHT_WAKE_LOCK`（`setReferenceCounted(false)`），这样即使切回被采集的目标软件，屏幕也不会按休眠时间熄掉；点「停止」/ 退出应用时服务 `onDestroy` 释放，系统原样接管自动熄屏。用 `PARTIAL` 只保 CPU 不保屏，没有效果，所以这里用屏幕级锁。
- **打开应用不再常亮**：v1.03 移除了 `MainActivity` 的窗口级 `FLAG_KEEP_SCREEN_ON`（`onCreate`/`onResume` 都不再加），所以只是打开 App、没开始采集时会按系统「休眠时间」正常熄屏。
- **两条早退路径也释放锁**：保活模式（授权后带 region 之前启动的前台服务）与「选区参数不完整」的失败返回，都显式调用 `releaseScreenOn()`，避免上一轮采集的锁遗留。
- **选区界面仍常亮**：`RegionSelectActivity` 保留 `FLAG_KEEP_SCREEN_ON` —— 它是只在拖框时存在的全屏页面，几秒内确认即关闭，拖框时手指悬停不会触发休眠。
- 设置页文案改为「仅采集期间生效：点开始后不熄屏，点停止或退出应用立即恢复系统自动熄屏」。

本版改动（v1.01）：
- **修「展示不全」根因**：`body` 原来用 `height:100%`，内容溢出后 `padding-bottom` 失效，滚到页面最底部时最后一块面板（实时趋势）会被底部导航条压住约 60px，所以 6 行只露出 5 行。改为 `html{height:100%}` + `min-height:100%`，滚到底后趋势图整块完整露出（6 行全见，距导航条还有 28px 余量）。
- **格子尺寸**：单元格 30→28px、圆半径 10→9.4、内边距 8→7，整图高度 196→182px，首页一屏更从容。
- **新的排布规则**：一段连续同类结果先在本列**从上到下**叠满 6 格；第 7 期还是同类时**不再跳到下一列顶部**，而是停在最底行向右**横向延伸**（视觉上就是底部一条横线，与画的那条蓝线一致）；**一旦换色（红），新一段紧挨着「上一段第一个结果」右侧那一列、从第 1 行重新往下排**——不是接在长龙尾巴后面（尾巴只占最底行，换色时回到顶部与上一段首格对齐）；若该列最底行已被上一段尾巴占住，那一格顺延到右边第一个空格。和局仍不占格，只叠在上一个结果圈上。
- **横向滚动**：底部延伸越久列数越多，画布自动加宽并滚到最新一格；同时修掉了「数据未超出可视区却出现 26px 虚假横向滚动」的宽度取整问题（`ceil`→`floor`）。
- 版本号统一为 **1.01**（`android/app/build.gradle` versionCode 101 / versionName 1.01、`package.json` 1.0.1、设置页文案 v1.01）。

本轮补丁（识别纠错，同属 1.01）：
- **问题**：真机出现「红 8 → 红 3」「红 2 → 红 3」，且都是同一引擎的多路变体给出同一错值（显示「三取二 / 单次采纳」）。同一张图换三种预处理的票**并不独立**，凑够两票就采信会放大同一种误读。
- **新增视图 B（单字直读改为每帧必跑）**：把「数字那个字」用连通域切出来、留白、放大后单独 OCR。图里只剩一个字，没有「点」（四点底会被读成 4）、没有卡片背景，和整块视图互为交叉验证。
- **新增视图 C（模板匹配，完全不看 OCR）**：把切出来的字归一化成 18×24 覆盖率网格，和 0~9 的三种粗体模板（sans/serif/mono）算 IoU，取最像的数字 + 领先幅度。2 / 3 / 5 / 7 这些「没有闭合环」的数字只能靠它区分。真机 4 张抓帧图实测：`8`→2 环判 8（置信 84）、`2`→模板判 2（置信 84）、`0`→居中单环判 0（88）、`3`→模板领先不足 0.02 不给意见（交回 OCR）。
- **决策顺序**：B 与 C 一致 → 采信；B 与 A 一致 → 采信；A/B 打架 → 单字图更干净，采信 B（C 明确支持 A 且置信 ≥80 时改采 A）；只剩一个视图 → 采信它，但 C 明确反对（≥78）时改采 C；全灭但 C 明确 → 采信 C；否则仍判「需复核」，绝不硬写。
- **选字修正**：原来「判读最自信的那批里取最左」，会把右边的「点」当数字（点的「口」是一个环，被误判成 9）。改为「数字一定比点窄」——只留宽高比 ≤1.0、非实心块的候选，取够高的最左一个。
- **环判读加固**：闭合环改为在「原掩码」和「膨胀 1px 的掩码」上都算一次取大值，笔画断一处就不会把 8 当成无环数字；判读文案同步（双环=8 / 居中单环=0 / 模板像 N）。
- **首页排版**：删掉「实时屏幕数据」标题右侧那条红色描述胶囊（`collect-hint`），标题不再被挤到换行。

此前版本（v7.7）为首页改版与「红 0」识别修复——**实时趋势图移到首页最下面、选区/开始/停止三个按钮不再竖排换行、标题前的红点换成财神图标、「屏幕采集模式」精简为「屏幕采集」并加问号弹窗（三步操作说明）、趋势图的和局不再单独占格（改为在当前最后一个结果圈上横穿绿线，连续出和多条等间距不重合）**；识别侧修掉了「红 0 一直识别失败」：扩宽形近字符映射并允许「O点」这类粘字元素，另加 Tesseract 第二引擎在两路投票，两引擎票数打平则判「需复核」不硬猜。v7.6 给「命中」二字加了 3 秒火焰特效；v7.5 把 OCR 前处理改为灰度 + 局部自适应阈值二值化，并改成「两票采纳 / 单次成功即采 / 全失败补采第四次」；v7.4 新增蓝/红单双六算法推测、终极6 六算法+红号规律推测。更早的 `v4.3`/`v4.2`/`v4.1`/`v4` 为系统级选区各修复版本，`v3` 及以前为概率教学/复盘版本。

**本轮（v7.6 命中火焰特效）**：
- **新增 `js/fire.js`**：单块固定全屏 canvas（`#fireCanvas`，`pointer-events:none`，z-index 9997 位于撒花层之下），按「命中」元素 `getBoundingClientRect()` 定位，元素被重渲染替换时沿用最后一次矩形，滚动/窗口变化会实时跟随。
- **火焰形态**：3 团原地摇曳的大火舌（正弦相位摆动）+ 上沿主力火苗 + 左右边缘上舔的小火苗 + 12% 概率的上升火星；粒子竖向拉长成火舌状，颜色由火心（近白偏黄）→ 橙红 → 火红随寿命过渡；底层叠一层暖红柔和辉光。
- **时间线**：0–3s 持续燃烧（带轻微抖动），3–4.4s 强度线性衰减、粒子熄灭加快、火星继续上飘，4.4s 后清屏；文字本身是 DOM，全程不位移、不变形，命中仍是红字。
- **边界与不遮挡**：火焰基座落在文字上沿之上，实测包围盒约为文字上方 35–40px、两侧各约 10px，不压字、不铺满屏；粒子用普通混合保色、透明度上限约 0.8，底下的红字始终可读。
- **降级**：`navigator.hardwareConcurrency ≤ 4` 或 `deviceMemory ≤ 3` 判为低端机 → 粒子上限 150→70、发射率减半、帧率压到 30fps、dpr 取 1；`prefers-reduced-motion: reduce` 时 `Fire.ignite()` 直接返回 false 不播动画。
- **接线**：`app.js` 在 `settle()` 判定本期命中时，取最新一条历史行的 `.fh-hit` 元素点火（每次命中只点一次）；`index.html` 引入脚本、`build-sync.js` 清单加入 `js/fire.js`、`style.css` 增加 `#fireCanvas` 规则。
- 校验：Playwright 实测——点火前后「命中」元素矩形完全一致（未位移未变形）、canvas `pointer-events:none`、4.9s 后画布像素全透明、`reducedMotion` 下 ignite 返回 false、无 JS 报错；APK 内已确认 `assets/public/js/fire.js`、`index.html` 引用、`style.css` 规则与 `app.js` 的 `Fire.ignite` 调用都在包内。


**本轮（v7.5 二值化前处理 + 补采重判）**：
- **灰度化**：按人眼亮度权重 `(299R+587G+114B)/1000` 转灰度，先去掉红蓝底色本身的色相干扰。
- **局部自适应阈值二值化**：积分图算每像素邻域均值（窗口半径 ≈ 字高 1/3）作局部阈值，亮度只跟周围比，蓝底/红底/高光渐变带来的整体偏亮偏暗被抵消；极性由选区外环（背景）平均亮度判断——深底取亮笔画、浅底取暗笔画，比例离谱再翻一次极性；阈值自适应抬降，前景占比控制在 1%~55%，避免整片糊黑或字被吃掉；最后按边界复制填充消除图像边缘的黑色噪点带，并清掉孤立单点。
- **识别决策改规则**：三次识别（①二值化 ②灰度拉伸 ③放大 1.6×）中**同一数字拿到 2 票即采纳**；**只有一次成功就采纳那一次**；**三次全失败、或结果互不相同（如 2/8/5）则补采第四次**（原始彩色图）重判；四次仍矛盾才判「需复核」、本帧不写入。状态栏会显示实际依据（三取二 / 单次采纳 / 补采后两票 / 第四次采纳）与逐次结果，便于核对。
- 校验：二值化逻辑用等价 JS 跑模拟游戏面板（蓝底白 8、红底白 6，叠高光渐变与噪点）出图确认笔画实心、背景干净（`build-temp/binarize-check.png`）；决策规则单测覆盖 10 种组合（`build-temp/test-decide.js`）；APK 内 `classes4.dex` 已确认含「二值化识别 / 单次采纳 / 补采后两票」等新逻辑。


**上一轮（v7.0 重命名/蓝左红右/导入导出/图标）状态**：已完整编译通过，产物在 `android/app/build/outputs/apk/debug/`。
- **全局蓝左红右**：概率卡（蓝大→红大→和局→终极6）、下一期推测概率（蓝大在上）、趋势图例、历史明细表（蓝列在前、红列在后）、CSV 列顺序、手动录入输入框顺序全部改为蓝左红右；最新一期与双抓帧预览本就是蓝左红右。
- **历史数据导出/导入（真机跑通）**：新增 `DataFilePlugin`，用 Android SAF 系统文件选择器（`ACTION_CREATE_DOCUMENT` 导出 / `ACTION_OPEN_DOCUMENT` 导入），无需存储权限。导出为 JSON 全量备份（历史记录 + 关注规则 + 预测统计 + 下一期号）；导入支持本 App JSON 备份（整体替换、带确认）与旧版 CSV（按蓝/红列解析、追加）。浏览器预览用 `a.download` + `<input type=file>` 降级，往返往返均测试通过。
- **桌面图标**：生成财神抱大元宝图标，替换各密度 `ic_launcher`/`ic_launcher_round`/`ic_launcher_foreground` 与 PWA 图标，背景色改红。
- **重命名**：应用名、页面标题、通知标题、manifest、package.json、README、APK 文件名全部从「数据监测台」改为「预测系统」。
**上一轮（v6.5 联动识别与和局预测）：**
- **双选区联动识别**：`ScreenCaptureManager.tick()` 改为先对两边各自做变化检测，只要任一边有变化，就从**同一个当前帧**重新识别蓝、红两边，不再因为某边显示「无变化」而跳过它——避免「一边识别出数字、另一边没识别」导致凑不齐一对、整条数据无法写入。只有两边都没变化才跳过整个周期；重读未变化的边是安全的，且红蓝来自同一时刻。状态栏对被带着重读的边标注「联动识别」。
- **和局保持预测不变**：`Predict.settle()` 遇到和局（tie）或异常期时返回 `'hold'`——不增加命中校验分母、不写命中历史、不改变预测方向，只把待验证目标顺延到下一期；`app.js` 据此沿用 `currentForecast()`（缓存的上次预测），不重新分析。日志提示「本期为和局 · 打平不参与校验，预测保持不变」。单测与浏览器回归均通过。
**上一轮（v6.4 序列模式预测）：**新增 `js/patterns.js`：在每期红蓝数字并集序列上挖掘三类模式——隔期（AA 后隔 1~2 期随机数字再出 T，如 9906）、连续（3~4 期递增/递减，如 4567）、交替（ABAB，如 4545）；规律页新增「数字序列模式」面板分组展示三类规则；预测模块 `predict.js` 把三类模式折算成结果分布作为第七路算法参与综合概率，规律强度的一致度分母改为实际路数。构造序列实测三类模式均被正确识别，浏览器无 JS 报错；APK 内已校验含 `assets/public/js/patterns.js`。**上一轮 v6.3：**修复 `build-sync.js` 文件清单漏掉 `js/predict.js` 的缺陷——此前该脚本未进 www/ 与 APK，真机上 `Predict` 为 undefined 导致 `renderProbAndPrediction()` 抛错、连带 `Chart.draw()` 不执行，表现为「预测一直不变 + 趋势不更新」；现已校验 APK 内 `assets/public/js/predict.js` 存在。app.js 增加模块缺失防御，单个模块缺失不再拖垮整页。趋势图改为四种读取结果各画一圈（红大红圈 / 蓝大蓝圈 / 和局绿圈带横线 / 终极6金圈带6），每期都画、按时间排列、最新一期虚线高亮。逐期注入 8 期数据实测：预测方向/概率、准确率、命中历史、趋势均随每期识别刷新，无 JS 报错。

### 终极6 的预测规则（当前代码实现，`js/ultimate.js`）

1. **定义与判定**：终极6 ⇔ `红 = 6 且 红 > 蓝`（蓝只能是 0–5）。判定看该期 `result === 'ultimate6'`。它属于红方（红圈里多一个 6），统计口径归入「红大」。
2. **样本整理**：剔除异常期、红蓝缺失或越界（不在 0–9）的期，按时间顺序排成 `yes / no` 序列（`yes` = 该期是终极6）。
3. **七路各自给一个「是终极6」的概率**：
   - **N-gram**：拿最近 3 期的 yes/no 后缀去历史里找同后缀，阶数从 3 阶往 1 阶退，命中样本 ≥2 即采用；都不足则回退近 20 期频率。
   - **马尔可夫**：一阶转移 0.45 + 二阶转移 0.55 混合；二阶没样本时退回一阶结果。
   - **贝叶斯**：先验 P(终极6) × P(上期红值|类) × P(上期蓝值|类)，拉普拉斯平滑取 `EPS=0.18`（终极6 稀疏，比主预测的 0.35 更轻）。
   - **LSTM**：yes/no one-hot → 隐层 4 → softmax 2；只用近 80 期、3 期上下文、16 轮、截断 BPTT、固定随机种子（同样数据每次结果一致）；不足 12 期不投票。
   - **滑动窗口**：10 / 20 / 50 期三窗，窗内按 `1.06^(距今天数)` 指数加权，三窗再按 `1/窗口` 混合。
   - **红号规律（终极6 专属）**：统计「前两期红号组合」（如 96 / 66 / 86）之后落到终极6 的历史比例；另算「隔期终极6」（上上期是终极6 → 本期也是的比例）与「隔两期」同口径。
4. **打分加权融合**：每路权重 = `(0.30 + 0.70 × min(1, ln(1+样本数)/ln81)) × (0.35 + 0.65 × 集中度)`，下限 0.02。集中度 = 分布平方和归一化（越一边倒越高）——样本多、结论越坚决的路权重越大。加权平均得 `pAlgo`。
5. **强规律再抬一档**：若红号规律里存在「样本 ≥3 且命中率 ≥50%」的候选（排序按 `命中率 × ln(1+样本)` 取第一），则 **P = 0.45×pAlgo + 0.55×pPattern**；没有强规律时 `P = pAlgo`。最后裁剪到 0.1%–99%。
6. **展示**：P > 50% 时横幅转红闪动并写「概率过半 · 重点留意」，横幅下方列出历史最高频的三个红号形态（如 `476 2/2 100%`）。
7. **关注模式加权（v1.04 起）**：规律页添加的三位码若末位是 6，且最近两期分别满足前两位，则本期与下一期的终极6 概率改为 `0.5 × pAlgo + 0.5`，覆盖第 5 条的 0.45/0.55 混合；两期过后自动回到常规算法。
8. **和上面两个数字的区别**：概率卡里的「终极6 概率」是主预测四分类分布中的一类（红大/蓝大/和/终极6 归一化），横幅里的大百分比是这里的独立二分类结果，两者算法不同、数值可以不一样。命中校验只校验红/蓝方向——终极6 出现时算「红大」命中。

版本演进：v4（系统级选区）→ v4.1（修 JS 插件桥）→ v4.2（授权流程+错误透传）→ v4.3（修 Android 14 getMediaProjection 时序 SecurityException）→ v5（内置离线 OCR，替代不可用的 HTTP 服务）→ v5.1（Otsu 自动极性 + 列投影切字，修失败死循环）→ v5.2（局部自适应阈值 + 连通域 + 逐字置信筛选，适配跨蓝/白/红面板窄条；新增每帧抓帧实拍）→ v5.3（宽裁剪解决数字被选区切边 + 多预处理投票 + 孔洞结构校验 + 几何自洽检查；去掉采集引擎里的静态基准图缩略图）→ v6.0（一次框两个选区，左蓝右红各认一个数字、各自独立变化检测与基准；抓帧预览左右并排）→ v6.1（改用 ML Kit 本地 OCR + 三次一致性校验；抓帧预览严格等于选区大小；修复某边失败却沿用旧值保存的问题）→ v6.2（三取二多数投票；按数据清洗→六算法并行→规律评分→综合概率→下一期推测链路分析；新增预测准确率与命中历史）→ v6.3（修复 predict.js 未同步导致预测/趋势失效；趋势改为四种结果各自成圈；每期识别都刷新预测与趋势）→ v6.4（新增隔期/连续/交替三类数字序列模式，规律页分组展示并纳入下一期推测的第七路算法）→ v6.5（双选区联动识别：任一边变化即同一帧重读两边，解决凑不齐一对；和局打平不参与命中校验且预测保持不变）→ v7.0（全局蓝左红右；历史数据 JSON 备份导出/导入真机跑通；财神抱元宝桌面图标；应用名改为预测系统）→ v7.1（预测命中红/未命中绿；和局显示绿色「和」且不计入准确率）→ v7.2（预测历史数值改蓝左红右并分色）→ v7.3（新增蓝/红单双六算法推测，展示连双/隔期双/隔两期双）→ v7.4（新增终极6六算法+红号规律推测；概率过半红色闪动；命中全屏震动撒花礼炮）→ v7.5（OCR 前处理改为灰度+局部自适应阈值二值化，白底黑字去底色干扰；三试规则改为两票采纳/单次成功即采/全失败补采第四次）→ **v7.6（「命中」文字火焰特效：透明光效层贴字燃烧 3 秒、渐弱熄灭并淡出，文字不动；低端机减粒子降帧、减弱动效时关闭）** → v7.7（首页改版：趋势图移到首页最下面；选区/开始/停止不再竖排；标题红点换财神图标；「屏幕采集」加问号弹窗说明三步操作；趋势图和局不占格改为在最后一个结果圈上横穿绿线、多条不重合；修复红 0 识别失败：形近字符映射放宽 + 允许「O点」粘字 + Tesseract 第二引擎两路投票、平票判需复核）→ **v7.8（红 0 根治：新增 GlyphShape 单字结构分析——连通域切出「数字那个字」单独留白放大后送 OCR，绕开「点」被读成 4；OCR 全灭或与结构矛盾时用闭合环数量/位置定案：0 单环居中、8 双环、6/9 环偏上下、4 无环；ML Kit 取字高度改为相对本帧最大字高）** → **v1.01（修趋势图展示不全：body 高度导致的底部遮挡；单元格 30→28px 让 6 行完整可见；排布改为「同类叠满 6 格后沿底部横向延伸，换色紧挨上一段首格右侧回到顶部」；修掉虚假横向滚动；版本号统一 1.01）** → **v1.02（趋势图终极6 归入红圈、圈内加 6 不再打断连续红段；红大/蓝大推测改成单双预测同款双栏样式并移到预测准确率上方；图例精简、高频数字无样本显示「—」；离线缓存补齐脚本）** → **v1.03（大小预测删掉六路结论行；单双预测的六路改成蓝/红各自最近六期的单双、左旧右新、最新一格高亮、随采集实时刷新；README 补充终极6 七路预测规则说明）** → **v1.04（关注模式参与终极6 预测：末位 6 的模式命中前两位后，连续两期按「规律 50% + 六算法 50%」加权；历史明细标题不再换行；屏幕常亮收紧为仅采集期间）** → **v1.05（选区记忆：蓝/红坐标前端 + 原生双持久化，重启后点选区直接沿用；长按可重框且默认摆在旧位置；设置页可清除）** → **v1.06（重启后 MediaProjection 授权失效时，点选区/开始自动补授权再采集）** → **v1.07（选区每次重新授权并带旧坐标框选；开始按钮按记忆/授权状态分支：无记忆先选区、无授权先授权、有授权直接采集）** → **v1.08（采集中点选区先自动停止采集再进框选，三个入口统一处理）** → **v1.09（修选区抓帧概率性黑屏：排空 ImageReader 积压旧帧后取当前帧 + 全黑重试与明确报错）** → **v1.10（选区倒计时浮层：切到目标软件后屏幕顶部显示 6→1 倒数，需开启「显示在其他应用上层」）** → **v1.11（修复倒计时第 1 秒闪退：浮层窗口改为全主线程操作，选区工作线程/抓帧全面异常兜底并串行化；采集中点选区不再闪退）** → **v1.12（修复蓝 0 偶发识别成 9：居中大环判 0 优先于模板 + 结构兜底；修复画面未变却重复识别保存：dHash 阈值放宽、失败帧推进基准、同帧指纹去重）** → **v1.13（内置 XGBoost AI 预测：4 个 80 特征树模型离线推理，首页切「算力预测/AI预测」tab 复用同一套展示，设置页可导入/导出/恢复模型；训练与推理口径统一）**。 → **v1.14（AI tab 界面优化：隐藏重复的方法明细卡；高频数字两个 tab 都从近30期现算、不再显示「—」；设置页「已加载」徽章不换行）**。 → **v1.15（修复「AI 模型尚未就绪」警告条加载完成后不消失；修复设置页大小模型样本数显示 0，补 samples 464）**。

**真机使用流程**：安装 → 打开 App → 点「选区」→ 首次在系统弹窗中确认屏幕采集授权 → 看到「请在 6 秒内切到目标软件」提示后切到被采集的另一个 App，让两个数字（左蓝右红）显示出来 → 6 秒后自动抓帧进入全屏选区 → 框住两个数字 → 确认 → 回 App 点「开始」。**之后重启 App 只需点一次「选区」沿用上次坐标（不再抓帧、不用重框）；要调位置长按「选区」或到设置页点「重新框选」，两个框默认摆在旧位置。**识别完全在手机本地进行，无需电脑、无需联网。首次启动会把 4MB 训练数据复制到 App 私有目录，稍等片刻即可。

已有 APK 的共性信息：

- 包名 `com.example.datamonitor`，应用名「预测系统」
- 支持 Android 5.1（API 22）及以上，targetSdk 34
- 本版已移除「下一期参考推测」，定位为历史统计与复盘工具
- 直接传到手机安装即可（需允许「安装未知来源应用」）；Debug 包如需正式分发建议改用正式签名

### 重新构建 APK

本机已内置编译所需工具链：JDK 17（`sdk/jdk-17.0.21.1+2`）、Android SDK（`sdk/`）、Gradle 8.2.1（`gradle-dist/`）、Capacitor Android 工程（`android/`）。改动网页代码后：

```bash
node build-sync.js                       # 同步静态文件到 www/ 并生成 Capacitor 资源
npx cap sync android                     # 同步到 android 工程
# 用 Gradle 构建（注意设置 TEMP 到可写目录、JAVA_HOME/ANDROID_HOME）
TEMP=./build-temp TMP=./build-temp JAVA_HOME=./sdk/jdk-17.0.21.1+2 \
  ./gradle-dist/extract/gradle-8.2.1/bin/gradle -p android assembleDebug --no-daemon
```

产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。

后台持续采集：本版已用 Android 前台服务（`CaptureService`，`mediaProjection` 类型）+ 通知权限实现真机后台保活，切到被采集 App 仍持续抓帧。本版已移除摄像头识别，不再请求相机权限。

## 五、合规与免责

- 仅在用户主动点击「开始」后启动采集；未启动时不读取任何数据。
- 本应用只处理你有权获取的数据，不包含任何绕过目标应用安全机制的能力。
- 本工具对已采集的历史数据做统计、复盘与统计性推测，**推测不构成任何决策建议**；若目标过程为公平独立随机，任何基于历史的规律都无法提高下一期命中率。
- 概率、模式挖掘与六算法推测均为对已发生事件的回顾统计，不代表未来会重现；预测准确率只反映「历史推测在本数据集上的命中比例」。
- 请在合法合规范围内使用。

## 六、更新发布（应用内「检查更新」：火山引擎 TOS / 阿里云 OSS）

`js/app.js` 里同时保留两套更新通道配置 `UPDATE_CHANNELS`，用 `UPDATE_PROVIDER` 选择当前通道（默认 `'tos'` 火山引擎 TOS；`'oss'` 为保留备用的阿里云 OSS）。**切换通道**只需把 `UPDATE_PROVIDER` 改成目标值，重新打包并把 `latest.json`（其中 `url` 指向同一通道的安装包）发到该通道即可，无需改下载/安装逻辑。

| 通道 | 清单地址（`UPDATE_CHANNELS.*.manifest`） | 安装包前缀 |
|---|---|---|
| 火山引擎 TOS（当前） | `https://softprogram.tos-cn-beijing.volces.com/mysoft/latest.json` | `mysoft/` |
| 阿里云 OSS（备用） | `https://oss-pai-oe5b7fk6rsf79npi2j-cn-shanghai.oss-cn-shanghai.aliyuncs.com/mysoft/latest.json` | `mysoft/` |

两套通道都把 APK 以 `.zip` 后缀上传（内容仍是原 APK 字节，`AppUpdaterPlugin.extractApk` 会自动识别「本身即 APK」并复制安装），清单 `url` 指向该 `.zip`。

### 6.1 火山引擎 TOS（默认）

- bucket：`softprogram`，region：`cn-beijing`，endpoint：`tos-cn-beijing.volces.com`，公网访问域名：`https://softprogram.tos-cn-beijing.volces.com`，桶权限公共读；对象前缀 `mysoft/`。
- 上传工具：`/f/tosutil/tosutil.exe`（凭证由 `tosutil config -e=tos-cn-beijing.volces.com -re=cn-beijing -i=<AK> -k=<SK>` 写入本机配置，AK/SK 不入库）。命令参考：

```bash
B=tos://softprogram/mysoft
# 固定覆盖同一个对象名：每次发布都把新包上传为 predict-update.zip（arm64 为 predict-update-arm64.zip）
/f/tosutil/tosutil.exe cp build-temp/predict-v1.xx.zip $B/predict-update.zip -acl=public-read
/f/tosutil/tosutil.exe cp build-temp/predict-v1.xx-arm64.zip $B/predict-update-arm64.zip -acl=public-read
/f/tosutil/tosutil.exe cp build-temp/latest.json $B/latest.json -acl=public-read -contentType=application/json -cacheControl=no-cache
```

**TOS 发布约定（v1.36 起）**：安装包统一用固定对象名 `mysoft/predict-update.zip`（arm64 用 `mysoft/predict-update-arm64.zip`）**覆盖上传**，TOS 的 `latest.json` 里 `url` 固定写 `https://softprogram.tos-cn-beijing.volces.com/mysoft/predict-update.zip`，不再随版本号换文件名；版本号只体现在 `latest.json` 的 `version` / `versionCode` 中。OSS 通道仍按版本号命名（如 `predict-v1.36.zip`）。

- 桶 CORS 已用 TOS Python SDK（`pip install tos`，用 `TosClientV2.put_bucket_cors`）配置：允许来源 `*`、方法 `GET/HEAD`、请求头 `*`，满足 WebView 跨域拉取 `latest.json`；原生下载走系统 HTTP，不受 CORS 限制。

### 6.2 阿里云 OSS（保留备用）

上传用 `/f/ossutil/ossutil`（凭证在 `~/.ossutilconfig`）。**注意**：配置文件里的 `endpoint` 是带 bucket 的专有域名，ossutil 会再拼一次 bucket 导致证书错误，因此每条命令都要用 `-e oss-cn-shanghai.aliyuncs.com` 覆盖为区域 endpoint；bucket 为 `oss-pai-oe5b7fk6rsf79npi2j-cn-shanghai`。

**阿里云 OSS 禁止用默认域名公网分发 `.apk` 对象**（`ApkDownloadForbidden`，要求绑定 CNAME）。因此 APK 必须以 `.zip` 后缀上传、内容仍是原 APK 字节；清单 `url` 指向该 `.zip`。

```bash
B=oss://oss-pai-oe5b7fk6rsf79npi2j-cn-shanghai/mysoft
E="-e oss-cn-shanghai.aliyuncs.com"
/f/ossutil/ossutil cp build-temp/predict-v1.35.zip $B/predict-v1.35.zip $E --acl public-read -f
/f/ossutil/ossutil cp build-temp/latest.json $B/latest.json $E \
  --content-type application/json --cache-control no-cache --acl public-read -f
```

### 6.3 清单格式

`latest.json`：`{ version, versionCode, date, url, notes, force }`。`url` 必须指向当前启用通道的安装包（TOS 用 `https://softprogram.tos-cn-beijing.volces.com/mysoft/predict-v1.xx.zip`，OSS 用 `https://oss-pai-oe5b7fk6rsf79npi2j-cn-shanghai.oss-cn-shanghai.aliyuncs.com/mysoft/predict-v1.xx.zip`）；清单响应需 `no-cache`。发布后「关于预测系统 → 检查更新」与每日自动检查都会读到新版本。

**与助手沟通切换**：直接说「把更新通道切换到 OSS」或「把更新通道切换到 TOS / 火山」即可，助手会改 `UPDATE_PROVIDER`、重新打包并把清单/安装包发到对应通道（另一通道保持不动）。

### 6.4 双通道分开打包（v1.36 起）

同一个版本可以给两条通道各出一个包：源码默认 `'tos'` 编译 TOS 通道版；再临时把 `js/app.js` 的 `UPDATE_PROVIDER` 改成 `'oss'` → `node build-sync.js && npx cap sync android` → `gradlew assembleDebug` 编译 OSS 通道版，随后把源码改回 `'tos'` 并重新 `node build-sync.js && npx cap sync android`（保持仓库与默认通道一致）。注意改完通道常量必须重新同步资源再编译，避免 Gradle 复用旧 assets 打出错误通道的包；校验方法：`unzip -p <apk> assets/public/js/app.js | grep "UPDATE_PROVIDER = "`。两个包的 `latest.json` 各自 `url` 指向本通道对应安装包（同名对象分别上传到各自桶的 `mysoft/`）。
