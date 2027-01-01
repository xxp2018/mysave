/* 应用外壳离线缓存；行情接口不缓存，保证刷新时取实时数据。
   v36：内置配置支持多服务方切换（默认 AntDigital MaaS / qwen4-max，可切回火山方舟 DeepSeek），仅随包分发、离线容忍缺失；
        按服务方关闭推理思考以稳定输出 JSON，并兼容数组形式返回。
   v37：端侧双模型按 ±1.5% 分箱 + 类别均衡 + 最近三年滚动窗口重训，模型与指数快照随包更新。
   v38：全面屏手势/系统返回键按页面历史栈逐页回退（弹窗/详情等覆盖层优先关闭），首页才交还系统退出。
   v39：检查更新弹窗改为屏幕垂直居中；AI 综合预测每设备每日调用上限由 10 次提高到 20 次。
   v40：K线 数据扩充为 4 级备援（东方财富→腾讯前复权→腾讯不复权→新浪），主源/前复权被拦截时详情页仍能加载。
   v44：AI 预测结果的跨日沿用改为按「交易日」判定（周末与节假日不计），周五生成的结果到下周一仍沿用。
   v45：新增相对低位与入场信号（六层流水线 + 四态结论 + K线标注 + 参数配置 + 自选提醒），仅作统计复盘。
   v46：详情页 K 线「全屏放大」改为真横屏（原生插件旋转 + 整屏铺满 + 旋转后重绘 + 退出还原方向与根数）。
   v47：首页顶部导航图标改用桌面 App 同款图标（红底蜡烛图 + 白色圆角底座）。
   v48：AI 准确性五项升级——屏蔽大盘环境特征重训（31/37）、均衡加权 isotonic 概率校准、
        max 概率按类别置信门槛（替代旧 margin）、二分类「涨vs不涨」通道 + 同日横截面分位排序、
        回归收益分位分档；未达门槛显示「信号不明确」而非反向信号。
   v49：顶部导航图标白边收至最细（1px）；AI 综合预测接口切回原来的火山方舟 DeepSeek。
   v50：交易日历延伸到 2027-12-31（按国务院/中金所官方休市安排生成 243 个交易日）；
        日历过期或加载失败时改用保守口径——拒绝跨日沿用而非用「非周末」误判节假日。
   v51：AI 推演页下线，改为「选股」——全市场按价格区间（默认 0~20 元）/排除ST/成交额门槛粗筛，
        再逐股用「相对低位与入场信号」同一引擎精筛；全市场列表新增四级备源（新浪优先 + 东财三源兜底）。
   v52：选股卡片重排——序号紧贴名称、现价加标签并放大、三项判定改色块；
        状态文案改为自解释（三项全满足 / 低位成立·待入场 / 接近低位），结果头补判定口径说明。
   模型约 25MB，逐个缓存并容忍单项失败，不阻塞外壳安装。
   v74（v1.12.21）：详情页与全屏横屏 K 线价格刻度改到左侧、以底衬胶囊浮在图上不占宽度（右侧不再空 46px）；
        玻璃皮肤整体加厚一档（卡片 .46→.64、头部与底栏白底同步上调），减少透底、提升可读性。
   v75（v1.12.22）：复盘口径修复——盘中生成的预测标为「暂定」、不写 done、不纳入命中统计，收盘后自动重算定稿；
        下一交易日严格按交易日历校验（缺日/停牌/未收盘不判定）；节假日在市场状态中识别为「非交易日」；
        交易日历统一到 js/trade-cal.js，交易时段与「今天」按北京时间（东八区）判定。
   v76（v1.12.23）：首页自选股新增排序（默认/涨幅↓↑/价格↓↑/换手率↓↑，置顶优先、排序持久化）；
        移除「添加股票」下方的提醒文字。
   v77（v1.12.24）：首页排序栏简化为一个类型一个按钮（默认/涨幅/价格/换手率），再次点击同一类型切换升降序。
   v82（v1.12.29）：更新链路可信校验——清单 RS256 验签（js/update-trust.js）+ APK SHA-256 指纹核对，验签/指纹不符拒绝安装。
   v83（v1.12.30）：首页自选股排序新增「成交量」（降序/升序切换，置顶优先、排序持久化）。
   v84（v1.12.31）：二分类 h1 概率按训练先验校正为真实命中率口径；详情页/复盘偏涨偏跌门槛改为 1.25/0.75 倍基准；AI 综合预测提示词 v4 同步。
   v85（v1.12.32）：复盘明细按交易日折叠（默认只展开最新一天）、日期下拉跳转、全部展开/收起、每次加载更早 14 天。
   v86（v1.12.33）：「我的」页移除设置上方的软件图标/名称/版本号信息模块。
   v87（v1.12.34）：详情页二分类 h1 方向改为 看涨 / 看跌 / 震荡 映射（基于已校准涨超 1.5% 概率），提示词 v5 同步。
   v88（v1.12.35）：复盘汇总命中率卡片新增横向柱状条（0~100%）。
   v89（v1.12.36）：复盘页移除「生成复盘」按钮，保留收盘后自动快照说明。
   v90（v1.12.37）：关于与免责声明弹窗改为屏幕垂直居中；「我的」页去掉顶部「设置」小标题。
   v91（v1.12.38）：新增「赤潮少年漫」红涨主题皮肤（浅红网点纸 + 粗黑描边 + 硬阴影 + 红色「涨！」）。
   v92（v1.12.39）：新增「樱花粉 · 静香」皮肤；皮肤切换栏改为横向滑动、按钮文字不换行。
   v93（v1.12.40）：自选分组 + 搜索；复盘本地模型口径统一为 看涨/看跌/震荡；复盘按个股统计 + 按 AI 置信度分层；AI 盘中时区改用北京时间。
   v94（v1.12.41）：预警新增均线（站上/跌破 MA5/10/20/60）与 N 日新高/新低条件、勿扰时段；K 线图叠加提醒位价位线与复盘预测点标记。
   v95（v1.12.42）：行情/分时/日K 数据源顺序调整为腾讯优先、东方财富殿后，避免东财不可达时首页与详情页长时间空白。
   v96–v101（v1.12.43–v1.12.48）：置顶按钮固定宽度；AI 综合预测失败提示/重试/备用数据源、免费模型不计次等迭代。
   v102（v1.12.49）：AI 综合预测调用中不再显示重试/切换数据源进度提示，只保留「生成中…」。
   v103（v1.12.50）：AI 综合预测卡片去掉「（备用数据源）」和「免费模型 · 不计次数、不计估算」文案。
   v104（v1.13.0）：新增「量化策略实验室」页面（js/quant.js 随包预缓存）——33 个技术因子零代码组合策略、
        本机 Python 后端（FastAPI + baostock + vectorbt）历史回测，报告含净值曲线 / 逐笔交易 / 基准对照；
        常驻合规提示：不荐股、不承诺收益、不接实盘。
   v105（v1.13.1）：Android 清单启用明文 HTTP（usesCleartextTraffic），修复真机访问本机策略后端 failed to fetch。
   v106（v1.13.2）：修复量化策略实验室退出后重登报 bindMain is not defined（移除未定义的事件绑定调用）。
   v108（v1.15.0）：真机端到端联调收口、后端自检/热备份/请求日志、参数网格寻优、社区策略克隆、报告导出与移动端打磨。
   v109（v1.15.1）：社区策略回测报告改为弹窗展示，社区卡片新增一键回测入口，不再埋在页面底部。
   v110（v1.15.2）：策略实验室移除风险提示条；新增/编辑策略改为弹窗；仅「我的策略」保留新建策略入口。
   v111（v1.15.3）：四页签顶部工具卡片统一（服务地址/退出登录），新建策略移入「我的策略」卡片标题行。
   v112（v1.15.4）：工具条移到四页签上方并压缩为一行；「我的策略」回测改弹窗（表单→同弹窗接续报告，可「‹ 改参数」退回）；
        社区不能克隆自己的策略（后端校验 + 前端本人策略隐藏克隆入口）。
   v113（v1.15.5）：重新打包发布（清单日期校正为当日、版本号顺延），功能与 v1.15.4 一致。
   v114（v1.15.6）：回测弹窗的股票代码 / 基准改为「自选股下拉 + 手动输入」双模式联动。
   v115（v1.15.7）：选股页新增「强势三连筛」策略（收盘后成交额前30 → 放量上涨 → 站稳5/10日线），原「相对低位入场」保留。
   v116（v1.15.8）：强势三连筛新增「把入选的 N 只加入自选」与成交额前 N 的逐只筛选明细，避免与「成交额Top30」一键加自选混淆。
   v117（v1.15.9）：首页「自选盯盘」标题旁显示自选股总数（过滤/搜索时显示当前数）。
   v118（v1.15.10）：股票详情页显示所属行业（内置 ai/industry_map.json 代码→行业名映射）。
   v119（v1.15.11）：首页自选分组筛选条新增一键删除分组（仅清除分组标记、保留自选股）。
   v120（v1.15.12）：删除分组弹窗支持选择「只删除分组」或「删除分组和股票（含价格提醒）」。
   v121（v1.15.13）：首页新增自选股上涨/下跌/平盘数量统计（红涨绿跌）；选股页「强势三连筛」置前并设为默认，「相对低位入场」移后。
   v122（v1.15.14）：首页自选股列表默认显示前 20 条，底部提供「显示更多」按钮每次再展开 20 条。
   v123（v1.15.15）：首页滑到底部出现喷火小火箭，点击带回顶部。
   v124（v1.15.16）：小火箭改为 Canvas 向下喷射火焰；热度页、复盘页也支持小火箭。
   v125（v1.15.17）：资讯页也接入回到顶部小火箭。
   v126（v1.15.18）：选股页出结果后也显示小火箭；小火箭与火焰整体缩小。
   v127（v1.15.19）：分时快照按体积裁剪与写入失败提示；「我的」新增数据备份与恢复（精简/完整两档 + 导入合并去重）。
   v128（v1.15.20）：存储用量统一按 UTF-16 字符口径（WebView 5MB 上限），导出文件大小按实际字节显示。
   v129（v1.15.21）：存储用量面板扩展为全部本地键明细与占比条。
   v130（v1.16.0）：预警条件扩展（均线金叉死叉 / 高点回撤 / 规则有效期）；板块订阅；分组重命名排序与批量管理；收盘一句播报。
   v131（v1.16.1）：首页自选搜索支持拼音首字母（如 gzmt 搜贵州茅台），新增 js/pinyin.js 预缓存。 */
var CACHE = 'sdtool-shell-v132';
var SHELL = [
  './', './index.html', './css/style.css', './ai/industry_map.json',
  './js/chart.umd.min.js', './js/api.js', './js/trade-cal.js', './js/store.js', './js/pinyin.js', './js/stats.js',
  './js/infer.js', './js/features.js', './js/ai-engine.js', './js/low-zone.js', './js/stockpick.js', './js/review.js', './js/llm-judge.js', './js/update-trust.js', './js/quant.js', './js/quant2.js', './js/app.js',
  './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'
];
var AI_ASSETS = [
  './ai/index_snapshot.json', './ai/trade_calendar.json', './models/manifest.json',
  './models/xgb_t1.json', './models/xgb_t2.json', './models/xgb_t3.json', './models/xgb_t4.json', './models/xgb_t5.json',
  './models/lgb_t1.json', './models/lgb_t2.json', './models/lgb_t3.json', './models/lgb_t4.json', './models/lgb_t5.json',
  './models/xgb_ret5.json', './models/lgb_ret5.json',
  /* v48 二分类「涨vs不涨」通道：5 周期 × 双模型，用于同日横截面分位排序 */
  './models/xgb_bin_t1.json', './models/xgb_bin_t2.json', './models/xgb_bin_t3.json',
  './models/xgb_bin_t4.json', './models/xgb_bin_t5.json',
  './models/lgb_bin_t1.json', './models/lgb_bin_t2.json', './models/lgb_bin_t3.json',
  './models/lgb_bin_t4.json', './models/lgb_bin_t5.json'
];

function cacheOne(c, url) {
  return fetch(url, { cache: 'reload' }).then(function (res) {
    if (!res || res.status !== 200) throw new Error('bad status ' + (res && res.status));
    return c.put(url, res);
  }).catch(function () { /* 单个资源失败不影响安装，联网时会再缓存 */ });
}

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL).then(function () {
      return Promise.all(AI_ASSETS.map(function (u) { return cacheOne(c, u); })).then(function () {
        /* 内置大模型配置仅随安装包分发（不入 Git），缺失时容忍，不影响离线安装 */
        return cacheOne(c, './js/llm-builtin.js');
      });
    });
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(caches.match(req).then(function (hit) {
    var network = fetch(req).then(function (res) {
      if (res && res.status === 200) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () { return hit; });
    return hit || network;
  }));
});
