import fs from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@repo/db";
import { aiCostLogs, events, users } from "@repo/db/schema";
import { STORAGE_ROOT, storageDriver } from "@/lib/storage";
import { tosUsage } from "@/lib/tos";

/**
 * 成本看板（需求 12 章「成本看板（ai_cost_log + 存储与 CDN 用量）」、11.8 观测口径、15.5 毛利）。
 *
 * 三件事：
 * 1. AI 台账：每次模型调用记 input/output token 与金额（11.8 「每次调用记 token 与金额」）。
 *    没有埋点就永远不知道哪个功能在烧钱 —— 所以这里既给记账函数，也给读的聚合。
 * 2. 存储用量：直接扫 STORAGE_ROOT 的几个子目录，按目录算体积。
 * 3. 两个生死线：诊断支出 ≤ 会员收入的 25%（15.8 风险表）、每活跃用户月存储带宽成本 < ¥0.5（13 章）。
 *
 * 价格表是「占位价」，单位统一为「元 / 百万 token」，按真实账单改这一处即可。
 */

export type CostScene = "analysis" | "diagnosis" | "asr" | "copy" | "translate" | "other";

export const SCENE_LABEL: Record<string, string> = {
  analysis: "结构分析",
  diagnosis: "深度诊断",
  asr: "语音转字幕",
  copy: "文案/提示词",
  translate: "翻译",
  other: "其它",
};

/** 元 / 百万 token。改价只改这里。 */
const PRICE: Record<string, { in: number; out: number }> = {
  "doubao-seed-1.6-flash": { in: 0.15, out: 1.5 },
  "doubao-seed-1.6": { in: 0.8, out: 2 },
  "deepseek-v3": { in: 2, out: 8 },
  "qwen-plus": { in: 0.8, out: 2 },
};
const FALLBACK_PRICE = { in: 0.8, out: 2 };

export function priceOf(model: string): { in: number; out: number } {
  return PRICE[model] ?? FALLBACK_PRICE;
}

/** 按 token 估一笔钱（元，保留 6 位小数，别让台账出现 0.000001 的浮点噪音） */
export function estimateCostCny(model: string, inputTokens: number, outputTokens: number): number {
  const p = priceOf(model);
  const raw = (Math.max(0, inputTokens) / 1_000_000) * p.in + (Math.max(0, outputTokens) / 1_000_000) * p.out;
  return Math.round(raw * 1_000_000) / 1_000_000;
}

export interface AiCostRecord {
  userId?: string | null;
  scene: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  /** 不传就按价格表估 */
  costCny?: number;
}

/** 记一笔。返回写进去的那行 id。 */
export async function recordAiCost(rec: AiCostRecord): Promise<string> {
  const inputTokens = Math.max(0, Math.trunc(rec.inputTokens ?? 0));
  const outputTokens = Math.max(0, Math.trunc(rec.outputTokens ?? 0));
  const costCny = rec.costCny ?? estimateCostCny(rec.model, inputTokens, outputTokens);
  const rows = await db
    .insert(aiCostLogs)
    .values({
      userId: rec.userId ?? null,
      scene: rec.scene,
      model: rec.model,
      inputTokens,
      outputTokens,
      costCny: Math.max(0, costCny),
    })
    .returning({ id: aiCostLogs.id });
  return rows[0]!.id;
}

export type CostVerdict = "good" | "watch" | "bad" | "na";

export interface CostKpi {
  key: string;
  label: string;
  value: string;
  target: string;
  ratio: number | null;
  verdict: CostVerdict;
  hint: string;
}

export interface SceneRow {
  scene: string;
  label: string;
  calls: number;
  costCny: number;
  inputTokens: number;
  outputTokens: number;
  /** 占本月 AI 支出的比例：0–1 */
  share: number;
}

export interface DayRow {
  day: string;
  costCny: number;
  calls: number;
  /** 相对本月最高一天的柱高：0–1 */
  height: number;
}

export interface StorageBucket {
  key: string;
  label: string;
  bytes: number;
  files: number;
}

export interface CostDetailRow {
  id: string;
  scene: string;
  label: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costCny: number;
  at: string;
  who: string;
}

export interface CostBoard {
  monthLabel: string;
  monthCostCny: number;
  budgetCny: number;
  budgetRatio: number | null;
  budgetVerdict: CostVerdict;
  todayCostCny: number;
  callsMonth: number;
  deepAvgCny: number | null;
  scenes: SceneRow[];
  models: SceneRow[];
  days: DayRow[];
  storage: { totalBytes: number; buckets: StorageBucket[]; monthCny: number };
  kpis: CostKpi[];
  details: CostDetailRow[];
  /** 每活跃用户月存储成本（生死线 < ¥0.5），没活跃用户时为 null */
  perActiveCny: number | null;
  activeUsers: number;
}

const BUDGET_ENV = "AI_COST_MONTH_BUDGET_CNY";
const STORAGE_PRICE_ENV = "STORAGE_CNY_PER_GB_MONTH";
/** 阿里云 OSS 标准存储量级：¥0.12/GB/月；R2 更便宜。出网/CDN 无法在本机量，不算进这里。 */
const DEFAULT_STORAGE_PRICE = 0.12;
const DEFAULT_BUDGET = 50;
/** 每活跃用户月存储成本生死线（需求 13 章） */
const PER_ACTIVE_LINE = 0.5;

function numEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function monthBudgetCny(): number {
  return numEnv(BUDGET_ENV, DEFAULT_BUDGET);
}

export function storagePricePerGb(): number {
  return numEnv(STORAGE_PRICE_ENV, DEFAULT_STORAGE_PRICE);
}

const STORAGE_LABEL: Array<{ dir: string; label: string }> = [
  { dir: "outputs", label: "成片与转码" },
  { dir: "uploads", label: "用户上传原片" },
  { dir: "avatars", label: "头像" },
  { dir: "profile-covers", label: "主页背景图" },
  { dir: "shotplans", label: "分镜包导出" },
];

async function dirSize(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return { bytes: 0, files: 0 };
  for (const e of entries) {
    const full = path.join(dir, String(e.name));
    if (e.isDirectory()) {
      const sub = await dirSize(full);
      bytes += sub.bytes;
      files += sub.files;
    } else if (e.isFile()) {
      try {
        const st = await fs.stat(full);
        bytes += st.size;
        files += 1;
      } catch {
        /* 读不到就当 0，别因为一个坏文件把看板弄崩 */
      }
    }
  }
  return { bytes, files };
}

/** 存储用量：开了对象存储就按 TOS 前缀统计，没开的扫本地盘 */
export async function measureStorage(): Promise<{ totalBytes: number; buckets: StorageBucket[] }> {
  if (storageDriver() === "tos") {
    // v83：成片 / 切片 / 封面 / 用户原片都在桶里，只有头像、主页背景、分镜包还留本机
    const ON_TOS = new Set(["outputs", "uploads", "covers"]);
    const buckets: StorageBucket[] = [];
    let total = 0;

    const push = async (dir: string, label: string, onTos: boolean) => {
      const r = onTos
        ? await tosUsage(dir)
            .then((u) => ({ bytes: u.bytes, files: u.objects }))
            .catch(() => ({ bytes: 0, files: 0 }))
        : await dirSize(path.join(STORAGE_ROOT, dir));
      buckets.push({
        key: dir,
        label: `${label}（${onTos ? "TOS" : "本地"}）`,
        bytes: r.bytes,
        files: r.files,
      });
      total += r.bytes;
    };

    for (const item of STORAGE_LABEL) await push(item.dir, item.label, ON_TOS.has(item.dir));
    if (!STORAGE_LABEL.some((x) => x.dir === "covers")) await push("covers", "作品封面", true);

    // 本机还剩的那些（临时目录、导出、老封面残留）合成一条，总账才对得上
    const rootEntries = await fs.readdir(STORAGE_ROOT, { withFileTypes: true }).catch(() => []);
    const counted = new Set([...STORAGE_LABEL.map((x) => x.dir), "covers"]);
    let otherBytes = 0;
    let otherFiles = 0;
    for (const e of rootEntries) {
      if (!e.isDirectory() || counted.has(e.name)) continue;
      const r = await dirSize(path.join(STORAGE_ROOT, e.name));
      otherBytes += r.bytes;
      otherFiles += r.files;
    }
    if (otherBytes > 0 || otherFiles > 0) {
      buckets.push({ key: "other", label: "本机其它（临时/导出）", bytes: otherBytes, files: otherFiles });
      total += otherBytes;
    }
    return { totalBytes: total, buckets };
  }

  const buckets: StorageBucket[] = [];
  let total = 0;
  for (const item of STORAGE_LABEL) {
    const r = await dirSize(path.join(STORAGE_ROOT, item.dir));
    buckets.push({ key: item.dir, label: item.label, bytes: r.bytes, files: r.files });
    total += r.bytes;
  }
  // 其余目录（临时、hls 缓存等）合成「其它」，总账才对得上
  const rootEntries = await fs.readdir(STORAGE_ROOT, { withFileTypes: true }).catch(() => []);
  const known = new Set(STORAGE_LABEL.map((x) => x.dir));
  let otherBytes = 0;
  let otherFiles = 0;
  for (const e of rootEntries) {
    if (!e.isDirectory() || known.has(e.name)) continue;
    const r = await dirSize(path.join(STORAGE_ROOT, e.name));
    otherBytes += r.bytes;
    otherFiles += r.files;
  }
  if (otherBytes > 0 || otherFiles > 0) {
    buckets.push({ key: "other", label: "其它目录", bytes: otherBytes, files: otherFiles });
  }
  total += otherBytes;
  return { totalBytes: total, buckets };
}

const gb = (bytes: number): number => bytes / 1024 ** 3;
const money = (n: number): string =>
  n >= 100 ? `¥${n.toFixed(0)}` : n >= 1 ? `¥${n.toFixed(2)}` : n >= 0.01 ? `¥${n.toFixed(3)}` : n > 0 ? `¥${n.toFixed(4)}` : "¥0";
const pad2 = (n: number): string => String(n).padStart(2, "0");

function verdictOfRatio(r: number | null): CostVerdict {
  if (r === null) return "na";
  if (r < 0.7) return "good";
  if (r < 1) return "watch";
  return "bad";
}

export async function getCostBoard(): Promise<CostBoard> {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayStart = new Date(todayStart.getTime() - 6 * 24 * 3600 * 1000);
  const activeSince = new Date(now.getTime() - 30 * 24 * 3600 * 1000);

  const [monthRows, dayRows, recentRows, activeRows, storage] = await Promise.all([
    db
      .select({
        scene: aiCostLogs.scene,
        model: aiCostLogs.model,
        calls: sql<number>`count(*)::int`,
        cost: sql<number>`coalesce(sum(${aiCostLogs.costCny}), 0)::float8`,
        inputTokens: sql<number>`coalesce(sum(${aiCostLogs.inputTokens}), 0)::int`,
        outputTokens: sql<number>`coalesce(sum(${aiCostLogs.outputTokens}), 0)::int`,
      })
      .from(aiCostLogs)
      .where(gte(aiCostLogs.createdAt, monthStart))
      .groupBy(aiCostLogs.scene, aiCostLogs.model),
    db
      .select({
        day: sql<string>`to_char(${aiCostLogs.createdAt}, 'YYYY-MM-DD')`,
        cost: sql<number>`coalesce(sum(${aiCostLogs.costCny}), 0)::float8`,
        calls: sql<number>`count(*)::int`,
      })
      .from(aiCostLogs)
      .where(gte(aiCostLogs.createdAt, dayStart))
      .groupBy(sql`to_char(${aiCostLogs.createdAt}, 'YYYY-MM-DD')`),
    db
      .select({
        id: aiCostLogs.id,
        scene: aiCostLogs.scene,
        model: aiCostLogs.model,
        inputTokens: aiCostLogs.inputTokens,
        outputTokens: aiCostLogs.outputTokens,
        costCny: aiCostLogs.costCny,
        createdAt: aiCostLogs.createdAt,
        who: users.nickname,
      })
      .from(aiCostLogs)
      .leftJoin(users, eq(users.id, aiCostLogs.userId))
      .orderBy(desc(aiCostLogs.createdAt))
      .limit(20),
    db
      .select({ n: sql<number>`count(distinct coalesce(${events.userId}, ${events.meta} ->> 'vid'))::int` })
      .from(events)
      .where(gte(events.createdAt, activeSince)),
    measureStorage(),
  ]);

  const byScene = new Map<string, SceneRow>();
  const byModel = new Map<string, SceneRow>();
  let monthCost = 0;
  let callsMonth = 0;
  let deepCost = 0;
  let deepCalls = 0;
  for (const r of monthRows) {
    monthCost += r.cost;
    callsMonth += r.calls;
    const s = byScene.get(r.scene) ?? {
      scene: r.scene,
      label: SCENE_LABEL[r.scene] ?? r.scene,
      calls: 0,
      costCny: 0,
      inputTokens: 0,
      outputTokens: 0,
      share: 0,
    };
    s.calls += r.calls;
    s.costCny += r.cost;
    s.inputTokens += r.inputTokens;
    s.outputTokens += r.outputTokens;
    byScene.set(r.scene, s);

    const m = byModel.get(r.model) ?? {
      scene: r.model,
      label: r.model,
      calls: 0,
      costCny: 0,
      inputTokens: 0,
      outputTokens: 0,
      share: 0,
    };
    m.calls += r.calls;
    m.costCny += r.cost;
    m.inputTokens += r.inputTokens;
    m.outputTokens += r.outputTokens;
    byModel.set(r.model, m);

    if (r.scene === "diagnosis") {
      deepCost += r.cost;
      deepCalls += r.calls;
    }
  }
  const scenes = [...byScene.values()]
    .map((s) => ({ ...s, costCny: Math.round(s.costCny * 1e6) / 1e6, share: monthCost > 0 ? s.costCny / monthCost : 0 }))
    .sort((a, b) => b.costCny - a.costCny || b.calls - a.calls);
  const models = [...byModel.values()]
    .map((s) => ({ ...s, costCny: Math.round(s.costCny * 1e6) / 1e6, share: monthCost > 0 ? s.costCny / monthCost : 0 }))
    .sort((a, b) => b.costCny - a.costCny || b.calls - a.calls);

  // 近 7 天：没记的日子也要占一格，不然图会骗人
  const dayMap = new Map(dayRows.map((d) => [d.day, d]));
  const days: DayRow[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(todayStart.getTime() - i * 24 * 3600 * 1000);
    const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const hit = dayMap.get(key);
    days.push({ day: key.slice(5), costCny: Math.round((hit?.cost ?? 0) * 1e6) / 1e6, calls: hit?.calls ?? 0, height: 0 });
  }
  const maxDay = Math.max(...days.map((d) => d.costCny), 0);
  for (const d of days) d.height = maxDay > 0 ? d.costCny / maxDay : 0;

  const budget = monthBudgetCny();
  const budgetRatio = budget > 0 ? monthCost / budget : null;
  const budgetVerdict = verdictOfRatio(budgetRatio);
  const storageMonth = gb(storage.totalBytes) * storagePricePerGb();
  const activeUsers = activeRows[0]?.n ?? 0;
  const perActive = activeUsers > 0 ? storageMonth / activeUsers : null;
  const deepAvg = deepCalls > 0 ? deepCost / deepCalls : null;
  const todayCost = days[days.length - 1]?.costCny ?? 0;

  const kpis: CostKpi[] = [
    {
      key: "month",
      label: "本月 AI 支出",
      value: money(monthCost),
      target: `预算 ${money(budget)}`,
      ratio: budgetRatio === null ? null : Math.min(1, budgetRatio),
      verdict: budgetVerdict,
      hint: `${callsMonth} 次调用；占预算 ${budgetRatio === null ? "--" : `${Math.round(budgetRatio * 100)}%`}（预算用 ${BUDGET_ENV} 调）`,
    },
    {
      key: "deep-avg",
      label: "深度诊断单次均价",
      value: deepAvg === null ? "--" : money(deepAvg),
      target: "≤ ¥0.30",
      ratio: deepAvg === null ? null : Math.min(1, deepAvg / 0.3),
      // 单次成本是「低了才好」，这里 ratio 只用于画条，颜色单独判
      verdict: deepAvg === null ? "na" : deepAvg <= 0.3 ? "good" : deepAvg <= 0.4 ? "watch" : "bad",
      hint: deepAvg === null ? "本月还没有诊断记账" : `${deepCalls} 次共 ${money(deepCost)}；15.5 按 ¥0.3 留垫`,
    },
    {
      key: "storage",
      label: "存储占用",
      value: `${gb(storage.totalBytes).toFixed(2)} GB`,
      target: `${money(storageMonth)}/月`,
      ratio: null,
      verdict: "na",
      hint: `${storage.buckets.reduce((n, b) => n + b.files, 0)} 个文件；按 ¥${storagePricePerGb()}/GB/月 估，不含 CDN 出网`,
    },
    {
      key: "per-active",
      label: "每活跃用户月存储成本",
      value: perActive === null ? "--" : money(perActive),
      target: `< ¥${PER_ACTIVE_LINE}`,
      ratio: perActive === null ? null : Math.min(1, perActive / PER_ACTIVE_LINE),
      verdict: perActive === null ? "na" : perActive < PER_ACTIVE_LINE * 0.85 ? "good" : perActive < PER_ACTIVE_LINE ? "watch" : "bad",
      hint: `存储 ${money(storageMonth)} ÷ 近 30 天活跃 ${activeUsers} 人（需求 13 章生死线）`,
    },
  ];

  const details: CostDetailRow[] = recentRows.map((r) => {
    const at = new Date(r.createdAt);
    return {
      id: r.id,
      scene: r.scene,
      label: SCENE_LABEL[r.scene] ?? r.scene,
      model: r.model,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
      costCny: r.costCny,
      at: `${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ${pad2(at.getHours())}:${pad2(at.getMinutes())}`,
      who: r.who ?? "系统",
    };
  });

  return {
    monthLabel: `${now.getFullYear()} 年 ${now.getMonth() + 1} 月`,
    monthCostCny: Math.round(monthCost * 1e6) / 1e6,
    budgetCny: budget,
    budgetRatio,
    budgetVerdict,
    todayCostCny: todayCost,
    callsMonth,
    deepAvgCny: deepAvg,
    scenes,
    models,
    days,
    storage: { totalBytes: storage.totalBytes, buckets: storage.buckets, monthCny: storageMonth },
    kpis,
    details,
    perActiveCny: perActive,
    activeUsers,
  };
}

export { money as formatCny };
