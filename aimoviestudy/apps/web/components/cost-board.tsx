import type { CostBoard as CostBoardData, CostKpi } from "@/lib/ai-cost";
import { formatCny } from "@/lib/ai-cost";

/**
 * /admin 的成本看板（需求 12 章）。
 *
 * 排法和数据看板一致：先看 4 个数（本月 AI 支出 / 诊断单次均价 / 存储占用 / 每活跃用户成本），
 * 再看钱花在哪（场景、模型、近 7 天），最后是台账明细。
 */

const VERDICT_TEXT: Record<CostKpi["verdict"], string> = {
  good: "健康",
  watch: "接近",
  bad: "超线",
  na: "无数据",
};

function Kpi({ k }: { k: CostKpi }) {
  const width = k.ratio === null ? 0 : Math.max(2, Math.min(100, Math.round(k.ratio * 100)));
  return (
    <div className={`db-card ${k.verdict}`}>
      <div className="db-top">
        <span className="db-label">{k.label}</span>
        {/* 没有目标线的（存储体积）不挂状态签，省得看着像缺数据 */}
        {k.ratio !== null ? <span className={`db-pill ${k.verdict}`}>{VERDICT_TEXT[k.verdict]}</span> : null}
      </div>
      <div className="db-vals">
        <b>{k.value}</b>
        <span>{k.target}</span>
      </div>
      <div className="db-bar" aria-hidden="true">
        <i style={{ width: `${width}%` }} />
      </div>
      <p className="db-hint">{k.hint}</p>
    </div>
  );
}

const mb = (bytes: number): string => {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
};

export function CostBoard({ data }: { data: CostBoardData }) {
  const budgetPct = data.budgetRatio === null ? null : Math.round(data.budgetRatio * 100);
  const maxStorage = Math.max(...data.storage.buckets.map((b) => b.bytes), 1);

  return (
    <section className="cb-sec" id="cost">
      <div className="db-head">
        <div>
          <h2>成本看板</h2>
          <p className="db-lead">
            {data.monthLabel}。AI 台账按每次调用记 token 与金额（11.8），存储按 {formatCny(data.storage.monthCny)}/月
            估、不含 CDN 出网。诊断支出超会员收入 25%、每活跃用户存储超 ¥0.5 都要动手（13 / 15.8）。
          </p>
        </div>
        <div className="cb-month">
          <b>{formatCny(data.monthCostCny)}</b>
          <span>本月 AI · 预算 {formatCny(data.budgetCny)}</span>
          {budgetPct !== null ? (
            <div className="cb-budget" aria-hidden="true">
              <i style={{ width: `${Math.min(100, Math.max(2, budgetPct))}%` }} className={data.budgetVerdict} />
            </div>
          ) : null}
        </div>
      </div>

      <div className="db-grid cb-kpis">
        {data.kpis.map((k) => (
          <Kpi key={k.key} k={k} />
        ))}
      </div>

      <div className="cb-panels">
        <div className="cb-panel">
          <div className="db-gtitle">
            钱花在哪个功能
            <span>本月 {data.callsMonth} 次调用</span>
          </div>
          {data.scenes.length === 0 ? (
            <p className="cb-empty">本月还没有记账。AI 调用接上后，每次调用往 /api/ai/cost 记一笔就会出现在这里。</p>
          ) : (
            <ul className="cb-bars">
              {data.scenes.map((s) => (
                <li key={s.scene}>
                  <span className="cb-bl">{s.label}</span>
                  <span className="cb-bt" aria-hidden="true">
                    <i style={{ width: `${Math.max(2, Math.round(s.share * 100))}%` }} />
                  </span>
                  <b>{formatCny(s.costCny)}</b>
                  <em>
                    {s.calls} 次 · {Math.round(s.share * 100)}%
                  </em>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="cb-panel">
          <div className="db-gtitle">
            按模型
            <span>接新模型先加价格</span>
          </div>
          {data.models?.length ? (
            <ul className="cb-bars">
              {data.models.map((m) => (
                <li key={m.scene}>
                  <span className="cb-bl mono">{m.label}</span>
                  <span className="cb-bt" aria-hidden="true">
                    <i style={{ width: `${Math.max(2, Math.round(m.share * 100))}%` }} />
                  </span>
                  <b>{formatCny(m.costCny)}</b>
                  <em>
                    {m.calls} 次 · {(m.inputTokens + m.outputTokens).toLocaleString("zh-CN")} tok
                  </em>
                </li>
              ))}
            </ul>
          ) : (
            <p className="cb-empty">还没有模型调用记录。</p>
          )}
        </div>

        <div className="cb-panel">
          <div className="db-gtitle">
            近 7 天
            <span>今天 {formatCny(data.todayCostCny)}</span>
          </div>
          <div className="cb-days">
            {data.days.map((d) => (
              <div className="cb-day" key={d.day}>
                <span className="cb-dv">{d.costCny > 0 ? formatCny(d.costCny) : ""}</span>
                <span className="cb-dcol" aria-hidden="true">
                  <i style={{ height: `${Math.max(d.costCny > 0 ? 8 : 2, Math.round(d.height * 100))}%` }} />
                </span>
                <span className="cb-dl">{d.day}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="cb-panel">
          <div className="db-gtitle">
            存储构成
            <span>{mb(data.storage.totalBytes)} 合计</span>
          </div>
          <ul className="cb-bars cb-store">
            {data.storage.buckets.map((b) => (
              <li key={b.key}>
                <span className="cb-bl">{b.label}</span>
                <span className="cb-bt" aria-hidden="true">
                  <i style={{ width: `${Math.max(2, Math.round((b.bytes / maxStorage) * 100))}%` }} />
                </span>
                <b>{mb(b.bytes)}</b>
                <em>{b.files} 个文件</em>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="cb-table-wrap">
        <div className="db-gtitle">
          台账明细
          <span>最近 {data.details.length} 笔</span>
        </div>
        {data.details.length === 0 ? (
          <p className="cb-empty">还没有任何 AI 记账。</p>
        ) : (
          <table className="cb-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>场景</th>
                <th>模型</th>
                <th className="num">输入</th>
                <th className="num">输出</th>
                <th className="num">金额</th>
                <th>发起人</th>
              </tr>
            </thead>
            <tbody>
              {data.details.map((r) => (
                <tr key={r.id}>
                  <td className="mono">{r.at}</td>
                  <td>{r.label}</td>
                  <td className="mono">{r.model}</td>
                  <td className="num">{r.inputTokens.toLocaleString("zh-CN")}</td>
                  <td className="num">{r.outputTokens.toLocaleString("zh-CN")}</td>
                  <td className="num">{formatCny(r.costCny)}</td>
                  <td>{r.who}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
