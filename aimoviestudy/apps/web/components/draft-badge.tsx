"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

/**
 * 入口角标「还差 N 镜」（需求 F-5.11 的最后一环）：分镜稿写了 3 镜、只回填了 1 段，
 * 回到首页或侧栏就能看到还差 2 镜 —— 不然草稿存得再好，人也不会想起来回去交。
 *
 * 数据全在本机：`dy_shotplan_v1` 是有动作的分镜稿，`qj_upload_meta_v1` 是交片表单草稿
 * （v54 起里面带已传好的镜头）。所以这是一个纯客户端小件，服务端不用为它多查一次库。
 */

const META_KEY = "qj_upload_meta_v1";
const PLAN_KEY = "dy_shotplan_v1";

type Info = { left: number; planned: number; filled: number };

function compute(): Info | null {
  try {
    const meta = JSON.parse(localStorage.getItem(META_KEY) ?? "null") as {
      rows?: { asset?: { id?: string } }[];
    } | null;
    const plan = JSON.parse(localStorage.getItem(PLAN_KEY) ?? "null") as { action?: string }[] | null;
    const filled = Array.isArray(meta?.rows) ? meta.rows.filter((r) => r?.asset?.id).length : 0;
    // 只有真写了动作的才算「规划过」，和交片时的判定一致（空壳镜头不当计划）
    const planned = Array.isArray(plan) ? plan.filter((s) => (s.action ?? "").trim().length > 0).length : 0;
    const left = planned - filled;
    if (left <= 0) return null;
    return { left, planned, filled };
  } catch {
    return null;
  }
}

export function DraftBadge({ variant = "rail" }: { variant?: "rail" | "cam" }) {
  const [info, setInfo] = useState<Info | null>(null);
  const pathname = usePathname();

  // 壳子挂在 layout 里，客户端路由切换不会重挂 —— 所以每次换页都重算一遍
  useEffect(() => {
    // 挂载后再读：localStorage 在服务端渲染时不存在，直接读会 hydration 不一致
    setInfo(compute());
  }, [pathname]);

  // 从创作台存完草稿再点回首页、或者切回这个标签页时，也要跟着变
  useEffect(() => {
    const refresh = () => setInfo(compute());
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  if (!info) return null;

  if (variant === "cam") {
    return (
      <span className="cam-badge" aria-label={`还有 ${info.left} 镜没回填`}>
        {info.left > 9 ? "9+" : info.left}
      </span>
    );
  }
  return (
    <span className="draft-badge" title={`分镜稿 ${info.planned} 镜，已回填 ${info.filled} 镜`}>
      还差 {info.left} 镜
    </span>
  );
}
