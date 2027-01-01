"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * v87 缺件补推按钮（后台「存储对账」卡片里）。
 *
 * 点一下 → POST /api/admin/storage/push → 服务端逐条复核后推回桶 → router.refresh() 重算对账。
 * 不做二次确认：这是「把本机已有的文件补进桶」，只增不删，点错也不会丢东西。
 */

function mb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

interface Result {
  pushed: number;
  skipped: number;
  failed: number;
  bytes: number;
  remaining: number;
}

export function AdminStoragePush({ count, bytes }: { count: number; bytes: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null);

  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/storage/push", { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 失败时形态是 { ok:false, error: "原因" }（lib/http 的 fail）
        setMsg({ text: typeof body?.error === "string" ? body.error : `补推失败（HTTP ${res.status}）`, bad: true });
        return;
      }
      // 成功时 ok() 把字段铺在顶层：{ ok:true, pushed, skipped, failed, bytes, remaining, items }
      const r = body as Result;
      const parts = [`补推 ${r.pushed} 件（${mb(r.bytes)}）`];
      if (r.skipped) parts.push(`跳过 ${r.skipped}`);
      if (r.failed) parts.push(`失败 ${r.failed}`);
      if (r.remaining > 0) parts.push(`还剩 ${r.remaining} 件，再点一次`);
      setMsg({ text: parts.join(" · "), bad: r.failed > 0 });
      router.refresh();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : "网络错误", bad: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="sa-push">
      <button type="button" className="sa-btn" onClick={run} disabled={busy}>
        {busy ? "补推中…" : `补推这 ${count} 件 · ${mb(bytes)}`}
      </button>
      {msg && <span className={`sa-push-msg ${msg.bad ? "is-bad" : "is-ok"}`}>{msg.text}</span>}
    </span>
  );
}
