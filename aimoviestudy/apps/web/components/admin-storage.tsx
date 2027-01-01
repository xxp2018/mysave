import Link from "next/link";
import { AdminStoragePush } from "@/components/admin-storage-push";
import type { StorageAudit } from "@/lib/storage-audit";

/**
 * v84 存储对账卡片（后台「审核与数据」页）。
 *
 * 一屏回答三个问题：桶里有多少东西、库里登记的东西在不在、桶里有没有没人认领的。
 * 孤儿和缺件都只给前 20 条，全量清理走 `pnpm --filter @repo/worker exec tsx src/dev/storage-gc.ts`。
 */

function mb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function AdminStorage({ audit }: { audit: StorageAudit }) {
  const missingCount = audit.missingCount;
  // 三档结论：在架作品缺件（用户能看见）> 孤儿（占钱）> 历史缺件（不影响播放）
  const verdict =
    audit.missingInUse > 0
      ? { text: `${audit.missingInUse} 件在架作品缺件`, cls: "is-warn" }
      : audit.orphanCount > 0
        ? { text: `${audit.orphanCount} 个孤儿对象`, cls: "is-warn" }
        : missingCount > 0
          ? { text: `${missingCount} 件历史缺件（不影响播放）`, cls: "is-idle" }
          : { text: "桶与库一致", cls: "is-ok" };
  const when = audit.scannedAt.replace("T", " ").slice(0, 16);

  return (
    <section className="sa">
      <div className="sa-head">
        <h2>存储对账</h2>
        <span className={`sa-verdict ${verdict.cls}`}>{verdict.text}</span>
        <span className="sa-where">
          {audit.driver === "tos" ? "TOS 对象存储" : "本机盘"} · 扫于 {when}
          {audit.bucket.truncated ? "（本次扫描截断）" : ""}
        </span>
      </div>

      <div className="sa-stats">
        <div className="sa-stat">
          <b>{audit.bucket.objects}</b>
          <span>桶内对象 · {mb(audit.bucket.bytes)}</span>
        </div>
        <div className="sa-stat">
          <b>
            {audit.present}/{audit.expected}
          </b>
          <span>库里登记的主件在桶里</span>
        </div>
        <div className="sa-stat">
          <b>{audit.slices}</b>
          <span>HLS 切片（三档自适应）</span>
        </div>
        <div className="sa-stat">
          <b className={audit.missingInUse > 0 ? "is-warn" : ""}>{audit.missingInUse}</b>
          <span>缺件且被在架作品引用</span>
        </div>
        <div className="sa-stat">
          <b className={audit.orphanCount > 0 ? "is-warn" : ""}>{audit.orphanCount}</b>
          <span>孤儿对象 · {mb(audit.orphanBytes)}</span>
        </div>
      </div>

      {audit.localDisk.files > 0 && (
        <p className="sa-local">
          <b>本机工作盘</b>：outputs/ 与 covers/ 还压着 {audit.localDisk.files} 个文件 {mb(audit.localDisk.bytes)}
          {audit.driver === "tos" ? (
            audit.localDisk.reclaimFiles > 0 ? (
              <>
                ，其中 {audit.localDisk.reclaimFiles} 个 {mb(audit.localDisk.reclaimBytes)} 已在桶里
                <span className="sa-flag is-fix">可回收</span>
                <code>… tsx src/dev/prune-local.ts --delete</code>
              </>
            ) : (
              <>，都已不在桶里（本机是唯一一份，别删）</>
            )
          ) : (
            <>，本地模式下这就是唯一存储</>
          )}
        </p>
      )}

      {audit.missing.length > 0 && (
        <div className="sa-block">
          <h3>
            缺件：库里有、桶里没有
            {audit.missingRecoverable > 0 && <>（本机还能补 {audit.missingRecoverable} 件）</>}
            {audit.missingLost > 0 && <>（彻底丢了 {audit.missingLost} 件）</>}
          </h3>
          <ul className="sa-list">
            {audit.missing.slice(0, 12).map((m) => (
              <li key={m.key}>
                <code>{m.key}</code>
                <span className={`sa-flag ${m.recoverable ? "is-fix" : "is-lost"}`}>
                  {m.inUse
                    ? m.recoverable
                      ? "在架 · 可补推"
                      : "在架 · 只能下架"
                    : m.recoverable
                      ? "可补推"
                      : "已丢失"}
                </span>
                <span className="sa-meta">
                  {m.kind} · {m.size > 0 ? mb(m.size) : "大小未记录"}
                  {m.videos.length > 0 && (
                    <>
                      {" · "}
                      {m.videos.slice(0, 2).map((v) => (
                        <Link key={v.id} href={`/watch/${v.id}`}>
                          {v.title}
                        </Link>
                      ))}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {missingCount > 12 && (
            <p className="sa-hint">
              只列前 12 件（全 {missingCount} 件）：
              <code>… tsx src/dev/storage-gc.ts --limit 200</code> 看完整清单。
            </p>
          )}
          {audit.missingInUse > 0 && (
            <p className="sa-hint sa-inuse">
              在架缺件 <b>{audit.missingInUse} 件</b>（别人点开就是黑屏）：
              {audit.missingInUseRecoverable > 0 && (
                <>
                  {" "}
                  补推能救 <b>{audit.missingInUseRecoverable}</b> 件；
                </>
              )}
              {audit.missingInUseLost > 0 && (
                <>
                  {" "}
                  补不回的 <b>{audit.missingInUseLost}</b> 件要转私密；
                </>
              )}{" "}
              <code>… tsx src/dev/heal-missing.ts --push --unpublish</code> 一次做完，被转私密的作品会给作者发一条通知。
            </p>
          )}
          {audit.missingUnused > 0 && (
            <p className="sa-hint">
              其中 <b>{audit.missingUnused} 条</b>桶和本机都没有、也没被任何作品/诊断/切片/图集引用（历史测试数据），
              可清账：<code>… tsx src/dev/resolve-missing.ts --delete</code>
              —— 被引用的一条都不会删。
            </p>
          )}
          {audit.missingRecoverable > 0 && audit.driver === "tos" && (
            <div className="sa-push-row">
              <AdminStoragePush count={audit.missingRecoverable} bytes={audit.missingRecoverableBytes} />
              <span className="sa-hint sa-push-note">
                本机还有一份、桶里没有的这类缺件点一下就能补回去（只增不删，可反复点）。
              </span>
            </div>
          )}
          <p className="sa-hint">
            补件：<code>… tsx src/dev/push-to-tos.ts</code> 会把本机还有的缺件补进桶（v84 起会连草稿/换封面的历史资产一起扫）。
          </p>
        </div>
      )}

      {audit.orphans.length > 0 && (
        <div className="sa-block">
          <h3>孤儿：桶里有、库里没人认领</h3>
          <ul className="sa-list">
            {audit.orphans.map((o) => (
              <li key={o.key}>
                <code>{o.key}</code>
                <span className="sa-meta">{mb(o.size)}</span>
              </li>
            ))}
          </ul>
          <p className="sa-hint">
            先跑 <code>… tsx src/dev/storage-gc.ts</code> 看清单，确认后加 <code>--delete</code> 真删。
          </p>
        </div>
      )}

      {verdict.cls === "is-ok" && (
        <p className="sa-hint">
          全部对得上：库里 {audit.expected} 个主件都在桶里，{audit.slices} 个切片有主，没有没人认领的对象。
        </p>
      )}
    </section>
  );
}
