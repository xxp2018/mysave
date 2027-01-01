"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { TopicOption, TopicRow } from "@/lib/admin-metrics";

/**
 * v65 的单专题转化表 + v66 的下钻 + v67 的处置 + v68 的「移出这一期」与两步确认 + v69 的「改挂」。
 *
 * v65 只回答「哪一期最能带人进作品」；v66 让行可点开，看是被哪条作品带进来的；
 * v67 把「看到这条不行怎么办」接上：作品名点开就在新标签看片（后台不跳走），
 * 旁边一个下架 / 恢复按钮，跟 /api/admin/moderate 共用同一套动作与审计日志；
 * v68 补两件：下架与移出要先点一次「确认」（前台可见性变了不能一按就炸），
 * 以及「移出这一期」——只解绑 topic_id，作品仍然公开可见；
 * v69 再补「改挂」：移出之后还能挂回某一期，挂错期也能直接换过去（还是不动可见性）。
 */

const pctText = (v: number | null) => (v === null ? "--" : `${v}%`);

const kindLabel = (kind: string) => (kind === "gallery" ? "图集" : kind === "text" ? "图文" : "视频");

/** 需要确认的动作，4 秒没再点就复原，免得「确认」按钮一直挂着被误点 */
const CONFIRM_MS = 4000;

export function TopicTable({ rows, options }: { rows: TopicRow[]; options: TopicOption[] }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string>("");
  /** 正在等第二次确认的按钮 key：`${videoId}:${kind}`，两个动作各自确认 */
  const [confirming, setConfirming] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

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

  return (
    <div className="db-tp-wrap">
      {err ? <p className="db-tp-err">处置失败：{err}</p> : null}
      <table className="db-tp">
        <thead>
          <tr>
            <th>专题</th>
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
                <td className="num">{r.workCount === null ? "--" : r.workCount}</td>
                <td className="num">{r.viewUV}</td>
                <td className="num">{r.openUV}</td>
                <td className="num">{r.commentUV}</td>
                <td className="num">{pctText(r.toOpen)}</td>
                <td className="num">{pctText(r.toComment)}</td>
              </tr>,
              on ? (
                <tr key={`${key}-detail`} className="db-tp-detail">
                  <td colSpan={7}>
                    {r.works.length ? (
                      <ul className="db-tp-works">
                        {r.works.map((w) => {
                          const off = w.visibility !== "public";
                          const pending = busy === w.id;
                          const askRemove = confirming === `${w.id}:remove`;
                          const askDetach = confirming === `${w.id}:detach`;
                          return (
                            <li key={w.id} data-work={w.id} data-visibility={w.visibility}>
                              <span className="db-tp-kind">{kindLabel(w.kind)}</span>
                              <Link className="db-tp-wt" href={`/watch/${w.id}`} target="_blank" rel="noreferrer">
                                {w.title}
                              </Link>
                              {off ? <span className="db-tp-off">已下架</span> : null}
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
                              </span>
                            </li>
                          );
                        })}
                      </ul>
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
