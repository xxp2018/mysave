import type { Dashboard, DauTrend, Metric, TopicRow } from "@/lib/admin-metrics";
import { VERDICT_LABEL } from "@/lib/admin-metrics";

/**
 * /admin 的数据看板。
 *
 * 每个指标一张卡：左边数字、右边目标，下面一根对着目标的进度条。
 * 条满 = 达标，条半 = 还差一半 —— 比一堆百分数好扫。
 * v64 加了 DAU 的 7 天柱状图（数字之外要看得见趋势）。
 */

function MetricCard({ m }: { m: Metric }) {
  const width = m.ratio === null ? 0 : Math.max(2, Math.min(100, Math.round(m.ratio * 100)));
  return (
    <div className={`db-card ${m.verdict}`} data-metric={m.key}>
      <div className="db-top">
        <span className="db-label">{m.label}</span>
        <span className={`db-pill ${m.verdict}`}>{VERDICT_LABEL[m.verdict]}</span>
      </div>
      <div className="db-vals">
        <b>{m.value}</b>
        <span>目标 {m.target}</span>
      </div>
      <div className="db-bar" aria-hidden="true">
        <i style={{ width: `${width}%` }} />
      </div>
      <p className="db-hint">{m.hint}</p>
    </div>
  );
}

/** DAU 的 7 天柱状图：柱子按当天最大值归一，今天的柱子高亮 */
function DauBars({ dau }: { dau: DauTrend }) {
  const max = Math.max(1, ...dau.series.map((p) => p.n));
  return (
    <div className="db-dau" data-dau={dau.series.map((p) => p.n).join(",")}>
      {dau.series.map((p, i) => {
        const on = i === dau.series.length - 1;
        return (
          <div key={p.date} className={`db-day ${on ? "on" : ""}`} title={`${p.date} · ${p.n} 人`}>
            <span className="db-dn">{p.n}</span>
            <div className="db-dcol">
              <i style={{ height: `${Math.max(3, Math.round((p.n / max) * 100))}%` }} />
            </div>
            <span className="db-dl">{p.label}</span>
          </div>
        );
      })}
    </div>
  );
}

function Group({ title, note, items }: { title: string; note: string; items: Metric[] }) {  return (
    <div className="db-group">
      <div className="db-gtitle">
        {title}
        <span>{note}</span>
      </div>
      <div className="db-grid">
        {items.map((m) => (
          <MetricCard key={m.key} m={m} />
        ))}
      </div>
    </div>
  );
}

const pctText = (v: number | null) => (v === null ? "--" : `${v}%`);

/**
 * v65：把专题转化拆到每一期。
 * 一张小表就够——比四张卡能对比：哪期打开的人多、哪期点开得多、哪期评得多。
 */
function TopicTable({ rows }: { rows: TopicRow[] }) {
  if (!rows.length) {
    return <p className="db-tp-empty">这 7 天还没有专题页的访问数据。等有人从首页点进专题，这里会按「哪一期」排出来。</p>;
  }
  return (
    <div className="db-tp-wrap">
      <table className="db-tp">
        <thead>
          <tr>
            <th>专题</th>
            <th className="num">打开</th>
            <th className="num">点开作品</th>
            <th className="num">点开后互评</th>
            <th className="num">打开 → 点开</th>
            <th className="num">点开 → 互评</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id ?? "__untagged"} data-topic={r.id ?? ""}>
              <td className="db-tp-title">{r.title}</td>
              <td className="num">{r.viewUV}</td>
              <td className="num">{r.openUV}</td>
              <td className="num">{r.commentUV}</td>
              <td className="num">{pctText(r.toOpen)}</td>
              <td className="num">{pctText(r.toComment)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdminDashboard({ data }: { data: Dashboard }) {
  const since = data.since;
  const pad = (n: number) => String(n).padStart(2, "0");
  const sinceLabel = `${pad(since.getMonth() + 1)}-${pad(since.getDate())} ${pad(since.getHours())}:${pad(since.getMinutes())}`;

  return (
    <section className="db-sec">
      <div className="db-head">
        <div>
          <h2>数据看板</h2>
          <p className="db-lead">
            近 {data.days} 天（{sinceLabel} 起）。人 = 登录用户 + 匿名浏览器 id 去重，和「事件条数」不是一回事。
          </p>
        </div>
        <div className="db-uv">
          <b>{data.homeUV}</b>
          <span>首页 UV</span>
        </div>
      </div>

      <Group title="首页 4 指标" note="需求 5.1.9" items={data.home} />

      <div className="db-group">
        <div className="db-gtitle">
          活跃与增长
          <span>按北京时间切天 · 每天去重人数</span>
        </div>
        <DauBars dau={data.dau} />
        <div className="db-grid">
          {data.growth.map((m) => (
            <MetricCard key={m.key} m={m} />
          ))}
        </div>
      </div>

      <div className="db-group">
        <div className="db-gtitle">
          专题转化
          <span>专题页 → 点作品 → 互评 · 按专题拆开</span>
        </div>
        <div className="db-grid">
          {data.topic.map((m) => (
            <MetricCard key={m.key} m={m} />
          ))}
        </div>
        <TopicTable rows={data.topicRows} />
      </div>
      <Group title="成长漏斗" note="需求 13 章" items={data.funnel} />
      <Group title="产品健康度" note="需求 13 章" items={data.product} />
    </section>
  );
}
