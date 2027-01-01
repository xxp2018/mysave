"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { TopicDay, TopicOption, TopicRow } from "@/lib/admin-metrics";

/**
 * v65 的单专题转化表 + v66 的下钻 + v67 的处置 + v68 的「移出这一期」与两步确认 + v69 的「改挂」。
 *
 * v65 只回答「哪一期最能带人进作品」；v66 让行可点开，看是被哪条作品带进来的；
 * v67 把「看到这条不行怎么办」接上：作品名点开就在新标签看片（后台不跳走），
 * 旁边一个下架 / 恢复按钮，跟 /api/admin/moderate 共用同一套动作与审计日志；
 * v68 补两件：下架与移出要先点一次「确认」（前台可见性变了不能一按就炸），
 * 以及「移出这一期」——只解绑 topic_id，作品仍然公开可见；
 * v69 再补「改挂」：移出之后还能挂回某一期，挂错期也能直接换过去（还是不动可见性）。
 * v71 加批量条：勾几条，一次改挂 / 移出 / 下架。
 * v72 加首日对比：上线当天带进来的人，与之后慢慢攒的人分开算。
 */

const pctText = (v: number | null) => (v === null ? "--" : `${v}%`);

const kindLabel = (kind: string) => (kind === "gallery" ? "图集" : kind === "text" ? "图文" : "视频");

/** 需要确认的动作，4 秒没再点就复原，免得「确认」按钮一直挂着被误点 */
const CONFIRM_MS = 4000;

export function TopicTable({ rows, options, days }: { rows: TopicRow[]; options: TopicOption[]; days: number }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string>("");
  /** 正在等第二次确认的按钮 key：`${videoId}:${kind}`，两个动作各自确认 */
  const [confirming, setConfirming] = useState<string | null>(null);
  /** v71 批量：勾了哪几条。只服务当前展开的那一期，换行就清空 */
  const [picked, setPicked] = useState<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // 展开换到另一期时，上一期的勾选留着会让人误以为「还在选」，一律清掉
  useEffect(() => {
    setPicked([]);
  }, [open]);

  if (!rows.length) {
    return <p className="db-tp-empty">这 7 天还没有专题页的访问数据。等有人从首页点进专题，这里会按「哪一期」排出来。</p>;
  }

  /** 两步确认：第一次点只把按钮换成「确认××」，第二次点才真干 */
  function needConfirm(key: string): boolean {
    if (timer.current) clearTimeout(timer.current);
    if (confirming === key) {
      setConfirming(null);
      return false;
    }
    setConfirming(key);
    timer.current = setTimeout(() => setConfirming(null), CONFIRM_MS);
    return true;
  }

  async function post(url: string, body: unknown) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json?.error ?? `HTTP ${res.status}`);
    }
    router.refresh();
  }

  /** 下架 / 恢复：走后台统一入口，写完 audit_logs 再刷新，让「在架作品」列当场变 */
  async function moderate(id: string, action: "remove" | "restore") {
    if (action === "remove" && needConfirm(`${id}:remove`)) return;
    setBusy(id);
    setErr("");
    try {
      await post("/api/admin/moderate", { kind: "video", id, action });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  /** 移出这一期：只解绑，不下架；作品从这期明细里消失，但仍公开可看 */
  async function detach(id: string) {
    if (needConfirm(`${id}:detach`)) return;
    setBusy(id);
    setErr("");
    try {
      await post("/api/admin/topic-work", { videoId: id, action: "detach" });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  /** 改挂到另一期（v69）：下拉本身就是「打开 + 选一项」这两个动作，不再叠一步确认 */
  async function attach(id: string, topicId: string) {
    if (!topicId) return;
    setBusy(id);
    setErr("");
    try {
      await post("/api/admin/topic-work", { videoId: id, action: "attach", topicId });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  /** v75 排位：提到第 1 / 取消手排。可逆、不影响可见性，不再叠两步确认 */
  async function rank(id: string, action: "top" | "unrank") {
    setBusy(id);
    setErr("");
    try {
      await post("/api/admin/topic-work", { videoId: id, action });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  /* ---- v71 批量：勾几条，一次改挂 / 移出 / 下架 ---- */

  function togglePick(id: string) {
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  /** 批量下架：后台的 moderate 只收单条，这里串行发；串行是为了让「哪条失败」能对上号 */
  async function batchModerate(action: "remove" | "restore") {
    if (!picked.length) return;
    if (action === "remove" && needConfirm("batch:remove")) return;
    setBusy("batch");
    setErr("");
    try {
      const failed: string[] = [];
      for (const id of picked) {
        const res = await fetch("/api/admin/moderate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "video", id, action }),
        });
        if (!res.ok) failed.push(id.slice(0, 8));
      }
      if (failed.length) setErr(`${failed.length} 条没成功（${failed.join("、")}）`);
      setPicked([]);
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  /** 批量移出 / 改挂：一条请求，服务端一条一条写审计 */
  async function batchTopicWork(action: "detach" | "attach", topicId?: string) {
    if (!picked.length || (action === "attach" && !topicId)) return;
    if (action === "detach" && needConfirm("batch:detach")) return;
    setBusy("batch");
    setErr("");
    try {
      await post("/api/admin/topic-work", { videoIds: picked, action, ...(topicId ? { topicId } : {}) });
      setPicked([]);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="db-tp-wrap">
      {err ? <p className="db-tp-err">处置失败：{err}</p> : null}
      <table className="db-tp">
        <thead>
          <tr>
            <th>专题</th>
            <th className="num" title="这一期生效当天打开专题页的人数；— 表示上线日不在看板窗口内">
              首日
            </th>
            <th className="num">在架作品</th>
            <th className="num">打开</th>
            <th className="num">点开作品</th>
            <th className="num">点开后互评</th>
            <th className="num">打开 → 点开</th>
            <th className="num">点开 → 互评</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const key = r.id ?? "__untagged";
            const on = open === key;
            // 「未挂专题」没有专题页也没有作品归属，展开没意义，就不给箭头
            const canOpen = r.id !== null;
            return [
              <tr key={key} className={`db-tp-row ${on ? "on" : ""}`} data-topic={r.id ?? ""} data-works={r.workCount ?? 0}>
                <td className="db-tp-title">
                  {canOpen ? (
                    <button
                      type="button"
                      className="db-tp-tog"
                      aria-expanded={on}
                      onClick={() => setOpen(on ? null : key)}
                    >
                      <span className="db-tp-arrow" aria-hidden="true">
                        ▸
                      </span>
                      {r.title}
                    </button>
                  ) : (
                    <span className="db-tp-plain">{r.title}</span>
                  )}
                </td>
                <td className="num db-tp-first" title={r.firstDay ? `上线当天打开 ${r.firstDay.viewUV} 人` : "上线日不在看板窗口内"}>
                  {r.firstDay ? r.firstDay.viewUV : "—"}
                </td>
                <td className="num">{r.workCount === null ? "--" : r.workCount}</td>
                <td className="num">{r.viewUV}</td>
                <td className="num">{r.openUV}</td>
                <td className="num">{r.commentUV}</td>
                <td className="num">{pctText(r.toOpen)}</td>
                <td className="num">{pctText(r.toComment)}</td>
              </tr>,
              on ? (
                <tr key={`${key}-detail`} className="db-tp-detail">
                  <td colSpan={8}>
                    {/* v72 首日 vs 之后：新一期上线当天到底带进来几个人，和之后慢慢攒的分开看 */}
                    <p className="db-tp-day" data-first={r.firstDay ? r.firstDay.viewUV : "__na"}>
                      {r.firstDay ? (
                        <>
                          <b>上线首日</b> 打开 {r.firstDay.viewUV} 人 · 点开 {r.firstDay.openUV} 人 · 互评{" "}
                          {r.firstDay.commentUV} 人
                        </>
                      ) : (
                        <>
                          <b>上线首日</b>
                          <span className="db-tp-day-na">不在看板窗口内（近 {days} 天），只算首日之后</span>
                        </>
                      )}
                      <span className="db-tp-day-sep">｜</span>
                      <b>首日之后</b> 打开 {r.later.viewUV} 人 · 点开 {r.later.openUV} 人 · 互评{" "}
                      {r.later.commentUV} 人
                    </p>
                    {/* v73 按天走势：首日之后是一个总数，看不出是「首日爆完就凉」还是「持续有人回流」
                        v74 起三条一起画：光有「打开」看不出人来了有没有点开、有没有留话 */}
                    {(() => {
                      const peak = r.daily.reduce((a, d) => Math.max(a, d.view, d.open, d.comment), 0);
                      if (!peak) return <p className="db-tp-spark-none">近 {days} 天没有打开记录</p>;
                      const bars = [
                        { k: "view", cls: "v", n: (d: TopicDay) => d.view },
                        { k: "open", cls: "o", n: (d: TopicDay) => d.open },
                        { k: "comment", cls: "c", n: (d: TopicDay) => d.comment },
                      ] as const;
                      return (
                        <div className="db-tp-spark" data-peak={peak} title={`近 ${days} 天每天打开 / 点开 / 互评的人数`}>
                          <span className="db-tp-legend" aria-hidden="true">
                            {bars.map((b) => (
                              <em key={b.k} className={`db-tp-dot ${b.cls}`}>
                                {b.k === "view" ? "打开" : b.k === "open" ? "点开" : "互评"}
                              </em>
                            ))}
                          </span>
                          {r.daily.map((d) => (
                            <span key={d.date} className="db-tp-bar" data-date={d.date} data-view={d.view} data-open={d.open} data-comment={d.comment}>
                              <b>{d.view}</b>
                              <span className="db-tp-track">
                                {bars.map((b) => {
                                  const n = b.n(d);
                                  return (
                                    <i
                                      key={b.k}
                                      className={`db-tp-col ${b.cls} ${n === peak ? "peak" : ""} ${n === 0 ? "zero" : ""}`}
                                      style={{ height: `${Math.max(3, Math.round((n / peak) * 100))}%` }}
                                    />
                                  );
                                })}
                              </span>
                              <small>{d.label}</small>
                            </span>
                          ))}
                        </div>
                      );
                    })()}
                    {r.works.length ? (
                      <>
                        {/* v71 批量条：勾了才亮，没勾就只提示「先勾」 */}
                        <div className="db-tp-batch" data-picked={picked.length}>
                          <label className="db-tp-all">
                            <input
                              type="checkbox"
                              className="db-tp-pick"
                              data-pick="__all"
                              checked={r.works.length > 0 && picked.length === r.works.length}
                              onChange={(e) => setPicked(e.currentTarget.checked ? r.works.map((w) => w.id) : [])}
                            />
                            全选
                          </label>
                          <span className="db-tp-count">已选 {picked.length} 条</span>
                          {(() => {
                            const targets = options.filter((o) => o.id !== r.id);
                            if (!targets.length) return null;
                            return (
                              <select
                                className="db-tp-move"
                                data-move="__batch"
                                disabled={!picked.length || busy === "batch"}
                                defaultValue=""
                                onChange={(e) => {
                                  const v = e.currentTarget.value;
                                  e.currentTarget.value = "";
                                  void batchTopicWork("attach", v);
                                }}
                              >
                                <option value="">批量改挂…</option>
                                {targets.map((o) => (
                                  <option key={o.id} value={o.id}>
                                    {o.activeDate ? `${o.activeDate.slice(5)} ${o.title}` : o.title}
                                    {o.status === "open" ? "" : "（已下线）"}
                                  </option>
                                ))}
                              </select>
                            );
                          })()}
                          <button
                            type="button"
                            className={`db-tp-act ${confirming === "batch:detach" ? "ask" : ""}`}
                            disabled={!picked.length || busy === "batch"}
                            onClick={() => void batchTopicWork("detach")}
                          >
                            {confirming === "batch:detach" ? "确认移出本期" : "移出本期"}
                          </button>
                          <button
                            type="button"
                            className={`db-tp-act ${confirming === "batch:remove" ? "ask" : ""}`}
                            disabled={!picked.length || busy === "batch"}
                            onClick={() => void batchModerate("remove")}
                          >
                            {confirming === "batch:remove" ? "确认下架" : "下架"}
                          </button>
                          {picked.length ? (
                            <button type="button" className="db-tp-act" onClick={() => setPicked([])}>
                              清空
                            </button>
                          ) : null}
                        </div>
                        <ul className="db-tp-works">
                          {r.works.map((w) => {
                            const off = w.visibility !== "public";
                            const pending = busy === w.id;
                            const askRemove = confirming === `${w.id}:remove`;
                            const askDetach = confirming === `${w.id}:detach`;
                            return (
                              <li
                                key={w.id}
                                data-work={w.id}
                                data-visibility={w.visibility}
                                className={picked.includes(w.id) ? "picked" : ""}
                              >
                                <input
                                  type="checkbox"
                                  className="db-tp-pick"
                                  data-pick={w.id}
                                  checked={picked.includes(w.id)}
                                  onChange={() => togglePick(w.id)}
                                  aria-label={`勾选 ${w.title}`}
                                />
                                <span className="db-tp-kind">{kindLabel(w.kind)}</span>
                                <Link className="db-tp-wt" href={`/watch/${w.id}`} target="_blank" rel="noreferrer">
                                  {w.title}
                                </Link>
                                {off ? <span className="db-tp-off">已下架</span> : null}
                                {/* v75：手排过的作品带一个位次徽标，运营一眼知道「这条是人提上来的」 */}
                                {w.rank !== null ? <span className="db-tp-rank" data-rank={w.rank}>第 {w.rank} 位</span> : null}
                                <span className="db-tp-wn">
                                  点开 {w.openUV} 人 · 互评 {w.commentUV} 人
                                </span>
                                <span className="db-tp-acts">
                                  {/* 改挂到别的期：把本行所属的这一期从候选里剔掉，免得「改挂到自己」 */}
                                  {(() => {
                                    const targets = options.filter((o) => o.id !== r.id);
                                    if (!targets.length) return null;
                                    return (
                                      <select
                                        className="db-tp-move"
                                        data-move={w.id}
                                        disabled={pending}
                                        defaultValue=""
                                        onChange={(e) => {
                                          const v = e.currentTarget.value;
                                          // 选完立刻回到「改挂…」占位：挂靠变了行会重新渲染，
                                          // 留着上一次的选中值会让人以为「已经挂在那儿了」
                                          e.currentTarget.value = "";
                                          void attach(w.id, v);
                                        }}
                                      >
                                        <option value="">改挂…</option>
                                        {targets.map((o) => (
                                          <option key={o.id} value={o.id}>
                                            {o.activeDate ? `${o.activeDate.slice(5)} ${o.title}` : o.title}
                                            {o.status === "open" ? "" : "（已下线）"}
                                          </option>
                                        ))}
                                      </select>
                                    );
                                  })()}
                                  <button
                                    type="button"
                                    className={`db-tp-act ${off ? "on" : ""} ${askRemove ? "ask" : ""}`}
                                    disabled={pending}
                                    onClick={() => moderate(w.id, off ? "restore" : "remove")}
                                  >
                                    {pending ? "…" : off ? "恢复" : askRemove ? "确认下架" : "下架"}
                                  </button>
                                  {off ? null : (
                                    <button
                                      type="button"
                                      className={`db-tp-act ${askDetach ? "ask" : ""}`}
                                      disabled={pending}
                                      onClick={() => detach(w.id)}
                                    >
                                      {askDetach ? "确认移出" : "移出本期"}
                                    </button>
                                  )}
                                  {/* v75 排位放在最后：提到第 1 只改专题页的先后，不动可见性；手排过的可一键取消。
                                      位置刻意排在「下架 / 移出」之后——处置动作的位置别被新功能挪走 */}
                                  {off ? null : (
                                    <button
                                      type="button"
                                      className={`db-tp-act db-tp-top ${w.rank === 1 ? "on" : ""}`}
                                      data-top={w.id}
                                      disabled={pending || w.rank === 1}
                                      onClick={() => void rank(w.id, "top")}
                                    >
                                      {w.rank === 1 ? "已在第 1" : "提到第 1"}
                                    </button>
                                  )}
                                  {w.rank !== null ? (
                                    <button
                                      type="button"
                                      className="db-tp-act"
                                      data-unrank={w.id}
                                      disabled={pending}
                                      onClick={() => void rank(w.id, "unrank")}
                                    >
                                      取消手排
                                    </button>
                                  ) : null}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </>
                    ) : (
                      <p className="db-tp-none">这一期还没有公开在架作品。</p>
                    )}
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}
