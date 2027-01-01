"use client";

import { useState } from "react";
import type { TopicRow } from "@/lib/admin-metrics";

/**
 * v65 的单专题转化表 + v66 的下钻。
 *
 * v65 只回答「哪一期最能带人进作品」；但看到「打开→点开 100%」还是不知道是被哪条作品打动的，
 * 所以行可点开：展开就看见这一期的作品各带进来几个人、评了几个人。
 * 客户端组件只为了这一处 useState，其他照旧服务端渲染。
 */

const pctText = (v: number | null) => (v === null ? "--" : `${v}%`);

const kindLabel = (kind: string) => (kind === "gallery" ? "图集" : kind === "text" ? "图文" : "视频");

export function TopicTable({ rows }: { rows: TopicRow[] }) {
  const [open, setOpen] = useState<string | null>(null);

  if (!rows.length) {
    return <p className="db-tp-empty">这 7 天还没有专题页的访问数据。等有人从首页点进专题，这里会按「哪一期」排出来。</p>;
  }

  return (
    <div className="db-tp-wrap">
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
                        {r.works.map((w) => (
                          <li key={w.id} data-work={w.id}>
                            <span className="db-tp-kind">{kindLabel(w.kind)}</span>
                            <span className="db-tp-wt">{w.title}</span>
                            <span className="db-tp-wn">
                              点开 {w.openUV} 人 · 互评 {w.commentUV} 人
                            </span>
                          </li>
                        ))}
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
