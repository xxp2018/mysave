/**
 * 命题的展示口径（v94 从专题页抽出来）。
 *
 * 为什么单独抽一个文件：专题页、`/upload?topic=` 深链（客户端）、投稿接口（服务端）
 * 三处都要回答「这期还剩多久 / 已经截止了吗」，口径一旦分叉就会出现
 * 「页面写着还剩 2 小时、接口却判已截止，交上去没挂上」这种最难查的错。
 *
 * 这个文件不 import 任何东西（尤其不 import db），客户端组件可以安全引用。
 */

export type TopicRules = Record<string, unknown> | null | undefined;

/** rules 里没填的三段约束落回默认口径（F-7.2 由运营配，不配就用文档默认） */
export function ruleOf(rules: TopicRules, key: "shots" | "duration" | "ratio", fallback: string): string {
  const v = rules?.[key];
  return typeof v === "string" && v ? v : fallback;
}

/**
 * 一期待多久：返回 {label, closed}。
 * `deadlineAt` 可能是 Date（服务端直读库）也可能是字符串（接口 JSON），两种都吃。
 */
export function deadlineOf(deadlineAt: Date | string | null | undefined): { label: string; closed: boolean } {
  if (!deadlineAt) return { label: "长期有效", closed: false };
  const when = deadlineAt instanceof Date ? deadlineAt : new Date(deadlineAt);
  if (Number.isNaN(when.getTime())) return { label: "长期有效", closed: false };
  const ms = when.getTime() - Date.now();
  const closed = ms <= 0;
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${pad(when.getMonth() + 1)}-${pad(when.getDate())} ${pad(when.getHours())}:${pad(when.getMinutes())}`;
  if (closed) return { label: `${stamp} 已截止`, closed: true };
  const hours = ms / 3600 / 1000;
  if (hours < 1) return { label: `还剩 ${Math.max(1, Math.round(ms / 60000))} 分钟`, closed: false };
  if (hours < 24) return { label: `还剩 ${Math.round(hours)} 小时 · ${stamp} 截止`, closed: false };
  return { label: `还剩 ${Math.floor(hours / 24)} 天 · ${stamp} 截止`, closed: false };
}

/** 一条命题能被人「参加」的条件：在架 + 未截止。运营把 status 设成 closed 也算关。 */
export function isJoinable(status: string | null | undefined, deadlineAt: Date | string | null | undefined): boolean {
  if ((status ?? "open") !== "open") return false;
  return !deadlineOf(deadlineAt).closed;
}
