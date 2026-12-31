"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { STYLES } from "@/content/styles";
import { PROMPT_TOOLS, promptTool } from "@/content/tools";
import { drawShotPoster } from "@/lib/shot-poster";

const SIZES = ["大特写", "特写", "近景", "中景", "中全", "全景", "远景"];
const MOVES = ["固定", "推", "拉", "摇", "移", "跟", "升降", "手持"];

const DRAFT_KEY = "dy_shotplan_v1";

export type ShotDraft = { size: string; move: string; dur: number; action: string };

type Shot = {
  id: string;
  size: string;
  move: string;
  dur: string;
  action: string;
};

const DEFAULT_SHOTS: Shot[] = [
  { id: "s1", size: "中景", move: "固定", dur: "3", action: "" },
  { id: "s2", size: "特写", move: "推", dur: "2", action: "" },
];

function newShot(i: number): Shot {
  return { id: `s${Date.now()}-${i}`, size: "中景", move: "固定", dur: "3", action: "" };
}

/** 风格参数压成一行：给每镜提示词当「外壳」，只取提示词第一句，避免整段噪音 */
function styleShell(code: string): { label: string; shell: string } {
  const s = STYLES.find((x) => x.code === code);
  if (!s) return { label: "", shell: "" };
  const first = s.prompt.split(/[。；]/)[0]?.trim() ?? "";
  return { label: `${s.code} ${s.name}`, shell: first };
}

export function ShotPlan({
  styleCode,
  onChange,
  initialPlan,
  fromTitle,
  fromFilled,
}: {
  styleCode: string;
  onChange?: (plan: ShotDraft[]) => void;
  /** 来自某条片子的旧稿：给了就优先于本地草稿，用于「按这份稿补交」 */
  initialPlan?: ShotDraft[];
  fromTitle?: string;
  fromFilled?: number;
}) {
  const [shots, setShots] = useState<Shot[]>(DEFAULT_SHOTS);
  const [loaded, setLoaded] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [fromDraft, setFromDraft] = useState(false);
  const [toolId, setToolId] = useState(PROMPT_TOOLS[0]!.id);
  const [posterBusy, setPosterBusy] = useState(false);
  const [posterErr, setPosterErr] = useState<string | null>(null);
  const applied = useRef(false);
  const tool = promptTool(toolId);

  // 草稿：进来先读回上次没写完的分镜
  useEffect(() => {
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Shot[];
        if (Array.isArray(parsed) && parsed.length) setShots(parsed.slice(0, 12));
      }
    } catch {
      // 坏数据直接忽略
    }
    setLoaded(true);
  }, []);

  // 旧稿预填：比本地草稿更具体，优先级更高（只覆盖这一次，之后照常存草稿）
  useEffect(() => {
    if (applied.current || !initialPlan?.length) return;
    applied.current = true;
    const next: Shot[] = initialPlan.slice(0, 12).map((s, i) => ({
      id: `p${Date.now()}-${i}`,
      size: SIZES.includes(s.size) ? s.size : "中景",
      move: MOVES.includes(s.move) ? s.move : "固定",
      dur: String(Math.max(1, Number(s.dur) || 3)),
      action: s.action ?? "",
    }));
    setShots(next);
    setFromDraft(true);
    setLoaded(true);
  }, [initialPlan]);

  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(shots));
    } catch {
      // 隐私模式下写不进去就算了
    }
  }, [shots, loaded]);

  // 把当前分镜报给 /upload，交片时一起落库（用于播放页对比「规划 vs 实际」）
  useEffect(() => {
    if (!loaded) return;
    onChange?.(
      shots.map((s) => ({
        size: s.size,
        move: s.move,
        dur: Math.max(0, Number(s.dur) || 0),
        action: s.action.trim(),
      })),
    );
  }, [shots, loaded, onChange]);

  const style = useMemo(() => styleShell(styleCode), [styleCode]);

  const totalSec = shots.reduce((sum, s) => sum + Math.max(0, Number(s.dur) || 0), 0);

  function patch(id: string, next: Partial<Shot>) {
    setShots((prev) => prev.map((s) => (s.id === id ? { ...s, ...next } : s)));
  }

  function promptOf(s: Shot, index: number): string {
    return tool.build({
      style: style.shell || "写实电影质感，自然光",
      shot: {
        size: s.size,
        move: s.move,
        action: s.action.trim(),
        dur: Math.max(0, Number(s.dur) || 0),
      },
      index,
    });
  }

  function packText(): string {
    const head = [
      `分镜包 · 取景`,
      style.label ? `风格：${style.label}` : "风格：未标注",
      `镜数：${shots.length} 镜｜总时长：${totalSec} 秒`,
      `提示词写法：按「${tool.name}」的参数习惯`,
      `导出时间：${new Date().toLocaleString("zh-CN")}`,
      "",
    ].join("\n");
    const body = shots
      .map((s, i) => {
        return [
          `【镜 ${i + 1}】${s.size} · ${s.move} · ${Math.max(0, Number(s.dur) || 0)}s`,
          `动作：${s.action.trim() || "（未填写）"}`,
          `提示词：${promptOf(s, i)}`,
          "",
        ].join("\n");
      })
      .join("\n");
    const tail = [
      "—— 怎么用 ——",
      `1) 把每镜提示词粘进 ${tool.name}（${tool.note}）`,
      "2) 一镜生成一条，时长按上面写的秒数裁",
      "3) 回到取景的创作台，按镜序回填、交片，就能拿到看片诊断",
    ].join("\n");
    return `${head}${body}\n${tail}\n`;
  }

  async function exportPoster() {
    if (posterBusy) return;
    setPosterBusy(true);
    setPosterErr(null);
    try {
      const blob = await drawShotPoster({
        styleLabel: style.label || "未标注风格（可在创作台选一套）",
        toolName: tool.name,
        totalSec,
        shots: shots.map((s, i) => ({
          size: s.size,
          move: s.move,
          dur: Math.max(0, Number(s.dur) || 0),
          action: s.action.trim(),
          prompt: promptOf(s, i),
        })),
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `分镜包-${new Date().toISOString().slice(0, 10)}.png`;
      a.click();
      URL.revokeObjectURL(url);
      void fetch("/api/shotplan/export", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ styleCode, shots: shots.filter((s) => s.action.trim()).length, totalSec, kind: "poster" }),
        keepalive: true,
      }).catch(() => undefined);
    } catch (e) {
      setPosterErr(e instanceof Error ? e.message : "长图导出失败");
    } finally {
      setPosterBusy(false);
    }
  }

  async function copyOne(s: Shot, i: number) {
    try {
      await navigator.clipboard.writeText(promptOf(s, i));
      setCopied(s.id);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      setCopied(null);
    }
  }

  function download() {
    const blob = new Blob([packText()], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `分镜包-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    // 打点：导出是本地下载，服务端看不到，这里回打一笔给 /me 的「分镜包导出率」当分母。
    // 打点失败不影响下载，所以不 await、不提示。
    void fetch("/api/shotplan/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ styleCode, shots: shots.filter((s) => s.action.trim()).length, totalSec }),
      keepalive: true,
    }).catch(() => undefined);
  }

  const overBudget = totalSec > 15;

  return (
    <section className="card shotplan">
      <div className="sp-head">
        <strong>分镜稿</strong>
        <span className="muted sp-meta">
          {shots.length} 镜 · 合计 {totalSec} 秒
          {overBudget ? (
            <em className="sp-warn"> · 超过 15 秒，新手先压回 3 镜以内</em>
          ) : shots.length > 3 ? (
            <em className="sp-warn"> · 首次拍先做 1–3 镜，剪得动再往上加</em>
          ) : null}
        </span>
      </div>
      {fromDraft && fromTitle ? (
        <p className="sp-from">
          已按《{fromTitle}》的分镜稿预填 {shots.length} 镜（上次回填了 {fromFilled ?? 0} 段）
          —— 缺的镜直接在这里补，动作和时长都能改，改完照常交片。
        </p>
      ) : null}

      <div className="sp-tools">
        <span className="sp-tools-label">你的工具</span>
        <div className="sp-tool-list" role="tablist" aria-label="选择你用的视频工具">
          {PROMPT_TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={t.id === toolId}
              className={`sp-tool${t.id === toolId ? " on" : ""}`}
              onClick={() => setToolId(t.id)}
            >
              {t.name}
            </button>
          ))}
        </div>
        <p className="sp-tool-note">{tool.note}</p>
      </div>

      <div className="sp-bar" aria-hidden>
        {shots.map((s, i) => {
          const w = totalSec > 0 ? (Math.max(0, Number(s.dur) || 0) / totalSec) * 100 : 0;
          return (
            <span
              key={s.id}
              className="sp-seg"
              style={{ width: `${Math.max(4, w)}%` }}
              title={`镜${i + 1} ${s.size} ${s.dur || 0}s`}
            />
          );
        })}
      </div>

      <div className="sp-list">
        {shots.map((s, i) => (
          <div key={s.id} className="sp-row">
            <span className="sp-no">{i + 1}</span>
            <div className="sp-fields">
              <div className="sp-inline">
                <select className="input sp-sel" value={s.size} onChange={(e) => patch(s.id, { size: e.target.value })}>
                  {SIZES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                <select className="input sp-sel" value={s.move} onChange={(e) => patch(s.id, { move: e.target.value })}>
                  {MOVES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                <label className="sp-dur">
                  <input
                    className="input"
                    value={s.dur}
                    onChange={(e) => patch(s.id, { dur: e.target.value.replace(/[^\d.]/g, "").slice(0, 4) })}
                    inputMode="decimal"
                  />
                  <span>秒</span>
                </label>
              </div>
              <input
                className="input"
                value={s.action}
                onChange={(e) => patch(s.id, { action: e.target.value })}
                placeholder="这一镜发生什么：谁、在哪、做什么（一句就够）"
                maxLength={120}
              />
              <p className="sp-prompt" title="就是这一镜要粘进工具的那句话">
                {s.action.trim() ? promptOf(s, i) : "填了动作，这里会生成这一镜要粘进工具的提示词"}
              </p>
            </div>
            <div className="sp-acts">
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyOne(s, i)}>
                {copied === s.id ? "已复制" : "复制提示词"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShots((prev) => prev.filter((x) => x.id !== s.id))}
                disabled={shots.length <= 1}
                aria-label="删掉这一镜"
              >
                删
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="sp-foot">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setShots((prev) => (prev.length >= 12 ? prev : [...prev, newShot(prev.length)]))}
          disabled={shots.length >= 12}
        >
          + 加一镜
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShots(DEFAULT_SHOTS)}>
          清空重写
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={download}>
          导出分镜包 .txt
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void exportPoster()} disabled={posterBusy}>
          {posterBusy ? "正在画长图…" : "导出长图 .png"}
        </button>
        <span className="muted sp-hint">{posterErr ?? "草稿自动存在这台设备，下次进来还在"}</span>
      </div>
    </section>
  );
}
