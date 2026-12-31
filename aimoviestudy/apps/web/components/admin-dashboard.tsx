import type { Dashboard, Metric } from "@/lib/admin-metrics";
import { VERDICT_LABEL } from "@/lib/admin-metrics";

/**
 * /admin 的数据看板。
 *
 * 每个指标一张卡：左边数字、右边目标，下面一根对着目标的进度条。
 * 条满 = 达标，条半 = 还差一半 —— 比一堆百分数好扫。
 */

function MetricCard({ m }: { m: Metric }) {
  const width = m.ratio === null ? 0 : Math.max(2, Math.min(100, Math.round(m.ratio * 100)));
  return (
    <div className={`db-card ${m.verdict}`}>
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

function Group({ title, note, items }: { title: string; note: string; items: Metric[] }) {
  return (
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
      <Group title="成长漏斗" note="需求 13 章" items={data.funnel} />
      <Group title="产品健康度" note="需求 13 章" items={data.product} />
    </section>
  );
}
