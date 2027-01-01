"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const KEY = "jq.topic.sort";
const SORTS = ["latest", "comments", "boost"];

/**
 * v77 记住排序：URL 里没写 sort 时（从「专题目录」点进来、手输地址），
 * 沿用上次选的排序。写死的默认是「最新提交」，对常看「最多互评」的人是每次都要重选。
 *
 * 只在**没有显式 sort** 时才补：地址栏带了参数就是访客的明确意图，不去覆盖。
 * 用 router.replace 而不是 location.assign，避免整页重载（筛选结果在服务端，仍会重取一次 RSC）。
 */
export function SortMemory({ sort }: { sort: string }) {
  const router = useRouter();

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(KEY);
    } catch {
      return; // 隐私模式下 localStorage 可能直接抛，记不住就算了，不能因此让页面报错
    }
    const url = new URL(window.location.href);
    const explicit = url.searchParams.get("sort");
    if (explicit) {
      if (SORTS.includes(explicit)) {
        try {
          localStorage.setItem(KEY, explicit);
        } catch {}
      }
      return;
    }
    if (!saved || !SORTS.includes(saved) || saved === sort) return;
    url.searchParams.set("sort", saved);
    router.replace(`${url.pathname}${url.search}`, { scroll: false });
  }, [sort, router]);

  return null;
}
