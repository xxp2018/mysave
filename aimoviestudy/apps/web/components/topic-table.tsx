"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { TopicRow } from "@/lib/admin-metrics";

/**
 * v65 的单专题转化表 + v66 的下钻 + v67 的处置。
 *
 * v65 只回答「哪一期最能带人进作品」；v66 让行可点开，看是被哪条作品带进来的；
 * v67 把「看到这条不行怎么办」接上：作品名点开就在新标签看片（后台不跳走），
 * 旁边一个下架 / 恢复按钮，跟 /api/admin/moderate 共用同一套动作与审计日志。
 */

const pctText = (v: number | null) => (v === null ? "--" : `${v}%`);

const kindLabel = (kind: string) => (kind === "gallery" ? "图集" : kind === "text" ? "图文" : "视频");

export function TopicTable({ rows }: { rows: TopicRow[] }) {
  const router = useRouter();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string>("");

  if (!rows.length) {
    return <p className="db-tp-empty">这 7 天还没有专题页的访问数据。等有人从首页点进专题，这里会按「哪一期」排出来。</p>;
  }

  /** 下架 / 恢复：走后台统一入口，写完 audit_logs 再刷新，让「在架作品」列当场变 */
  async function moderate(id: string, action: "remove" | "restore") {
    setBusy(id);
    setErr("");
    try {
      const res = await fetch("/api/admin/moderate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "video", id, action }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json?.error ?? `HTTP ${res.status}`);
      }
      router.refresh();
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
                              <button
                                type="button"
                                className={`db-tp-act ${off ? "on" : ""}`}
                                disabled={pending}
                                onClick={() => moderate(w.id, off ? "restore" : "remove")}
                              >
                                {pending ? "…" : off ? "恢复" : "下架"}
                              </button>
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
