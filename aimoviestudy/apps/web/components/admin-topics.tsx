"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/**
 * 专题配置面板（F-7.2）：左边一期一期列出来，右边/下方是编辑表单。
 * 新建与编辑共用一张表单，字段齐全 —— 命题、说明、三段约束、生效日期、截止、推荐位、状态。
 */

export interface TopicRow {
  id: string;
  title: string;
  brief: string | null;
  rules: Record<string, unknown> | null;
  activeDate: string | null;
  isFallback: boolean;
  deadlineAt: string | null;
  featuredRank: number | null;
  status: string;
  count: number;
}

interface FormState {
  id: string | null;
  title: string;
  brief: string;
  shots: string;
  duration: string;
  ratio: string;
  activeDate: string;
  deadlineAt: string;
  featuredRank: string;
  status: string;
}

const DEFAULT_RULES = { shots: "1～3 个镜头", duration: "3～15 秒", ratio: "1080×1920 竖屏" };

const ruleText = (rules: Record<string, unknown> | null, key: "shots" | "duration" | "ratio"): string => {
  const v = rules?.[key];
  return typeof v === "string" && v ? v : DEFAULT_RULES[key];
};

function emptyForm(): FormState {
  return {
    id: null,
    title: "",
    brief: "",
    shots: DEFAULT_RULES.shots,
    duration: DEFAULT_RULES.duration,
    ratio: DEFAULT_RULES.ratio,
    activeDate: "",
    deadlineAt: "",
    featuredRank: "",
    status: "open",
  };
}

function toForm(t: TopicRow): FormState {
  return {
    id: t.id,
    title: t.title,
    brief: t.brief ?? "",
    shots: ruleText(t.rules, "shots"),
    duration: ruleText(t.rules, "duration"),
    ratio: ruleText(t.rules, "ratio"),
    activeDate: t.activeDate ?? "",
    deadlineAt: t.deadlineAt ? toLocalInput(t.deadlineAt) : "",
    featuredRank: t.featuredRank === null ? "" : String(t.featuredRank),
    status: t.status,
  };
}

/** 2026-12-31T16:00:00.000Z → 2026-12-31T16:00（datetime-local 要的本地串） */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const fmtDeadline = (iso: string | null): string => {
  if (!iso) return "不限";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "不限";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function AdminTopics({ rows }: { rows: TopicRow[] }) {
  const router = useRouter();
  const [form, setForm] = useState<FormState>(emptyForm());
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  async function save() {
    if (!form.title.trim()) {
      setMsg("命题不能空着");
      return;
    }
    setBusy(true);
    setMsg("");
    const body = {
      ...(form.id ? { id: form.id } : {}),
      title: form.title,
      brief: form.brief || null,
      shots: form.shots || null,
      duration: form.duration || null,
      ratio: form.ratio || null,
      activeDate: form.activeDate || null,
      deadlineAt: form.deadlineAt || null,
      featuredRank: form.featuredRank ? Number(form.featuredRank) : null,
      status: form.status,
    };
    const res = await fetch("/api/admin/topics", {
      method: form.id ? "PATCH" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setMsg(json?.error ?? "保存没成功");
      return;
    }
    setMsg(form.id ? "改好了" : "新建好了");
    setForm(emptyForm());
    router.refresh();
  }

  async function toggle(t: TopicRow) {
    setBusy(true);
    const body = {
      id: t.id,
      title: t.title,
      brief: t.brief,
      shots: ruleText(t.rules, "shots"),
      duration: ruleText(t.rules, "duration"),
      ratio: ruleText(t.rules, "ratio"),
      activeDate: t.activeDate,
      deadlineAt: t.deadlineAt,
      featuredRank: t.featuredRank,
      status: t.status === "open" ? "closed" : "open",
    };
    const res = await fetch("/api/admin/topics", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setMsg(json?.error ?? "没改成");
      return;
    }
    setMsg(t.status === "open" ? "已下线" : "已上线");
    router.refresh();
  }

  async function remove(id: string) {
    setBusy(true);
    const res = await fetch(`/api/admin/topics?id=${id}`, { method: "DELETE" });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    setConfirmDel(null);
    if (!res.ok) {
      setMsg(json?.error ?? "没删掉");
      return;
    }
    setMsg("删掉了");
    if (form.id === id) setForm(emptyForm());
    router.refresh();
  }

  return (
    <div className="tp-wrap">
      <div className="tp-list">
        <div className="tp-list-head">
          <span>已配 {rows.length} 期</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setForm(emptyForm()); setMsg(""); }}>
            新建一期
          </button>
        </div>

        {rows.length === 0 ? (
          <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
            还没有专题。右边填一条命题，选一天或留空当常驻题。
          </p>
        ) : (
          <ul className="tp-rows">
            {rows.map((t) => (
              <li key={t.id} className={`tp-row ${form.id === t.id ? "on" : ""}`}>
                <div className="tp-row-main">
                  <div className="tp-row-title">
                    {t.featuredRank !== null ? <i className="tp-rank">{t.featuredRank}</i> : null}
                    <b>{t.title}</b>
                    <em className={`tp-st ${t.status}`}>{t.status === "open" ? "在线" : "下线"}</em>
                  </div>
                  <div className="tp-row-meta">
                    <span>{t.isFallback ? "常驻命题" : `生效 ${t.activeDate}`}</span>
                    <span>截止 {fmtDeadline(t.deadlineAt)}</span>
                    <span>{t.count} 条作品</span>
                  </div>
                </div>
                <div className="tp-row-acts">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setForm(toForm(t)); setMsg(""); }}>
                    编辑
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => toggle(t)}>
                    {t.status === "open" ? "下线" : "上线"}
                  </button>
                  {confirmDel === t.id ? (
                    <>
                      <button type="button" className="btn btn-sm tp-del" disabled={busy} onClick={() => remove(t.id)}>
                        确定删
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDel(null)}>
                        算了
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy || t.count > 0}
                      title={t.count > 0 ? "下面还有作品，先下线别删" : ""}
                      onClick={() => setConfirmDel(t.id)}
                    >
                      删除
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="tp-form">
        <div className="tp-form-head">
          <h3>{form.id ? "改这一期" : "新建一期"}</h3>
          {form.id ? <span className="tp-editing">正在编辑{rows.find((r) => r.id === form.id)?.title ?? ""}</span> : null}
        </div>

        <label className="tp-f">
          <span>命题</span>
          <input
            value={form.title}
            maxLength={40}
            placeholder="例：用一个镜头讲清一次犹豫"
            onChange={(e) => set({ title: e.target.value })}
          />
        </label>

        <label className="tp-f">
          <span>一句话说明</span>
          <textarea
            value={form.brief}
            maxLength={200}
            rows={3}
            placeholder="这期想看什么、为什么出这个题"
            onChange={(e) => set({ brief: e.target.value })}
          />
        </label>

        <div className="tp-f3">
          <label className="tp-f">
            <span>镜头数约束</span>
            <input value={form.shots} maxLength={20} onChange={(e) => set({ shots: e.target.value })} />
          </label>
          <label className="tp-f">
            <span>时长约束</span>
            <input value={form.duration} maxLength={20} onChange={(e) => set({ duration: e.target.value })} />
          </label>
          <label className="tp-f">
            <span>画幅约束</span>
            <input value={form.ratio} maxLength={24} onChange={(e) => set({ ratio: e.target.value })} />
          </label>
        </div>

        <div className="tp-f2">
          <label className="tp-f">
            <span>生效日期（空 = 常驻命题）</span>
            <input type="date" value={form.activeDate} onChange={(e) => set({ activeDate: e.target.value })} />
          </label>
          <label className="tp-f">
            <span>截止（过了就不收片）</span>
            <input type="datetime-local" value={form.deadlineAt} onChange={(e) => set({ deadlineAt: e.target.value })} />
          </label>
        </div>

        <div className="tp-f2">
          <label className="tp-f">
            <span>推荐位</span>
            <select value={form.featuredRank} onChange={(e) => set({ featuredRank: e.target.value })}>
              <option value="">不占推荐位</option>
              {Array.from({ length: 9 }, (_, i) => i + 1).map((n) => (
                <option value={String(n)} key={n}>
                  第 {n} 位
                </option>
              ))}
            </select>
          </label>
          <label className="tp-f">
            <span>状态</span>
            <select value={form.status} onChange={(e) => set({ status: e.target.value })}>
              <option value="open">在线</option>
              <option value="closed">下线</option>
            </select>
          </label>
        </div>

        <div className="tp-acts">
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={save}>
            {form.id ? "保存修改" : "新建"}
          </button>
          {form.id ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setForm(emptyForm()); setMsg(""); }}>
              取消编辑
            </button>
          ) : null}
          {msg ? <span className="tp-msg">{msg}</span> : null}
        </div>
      </div>
    </div>
  );
}
