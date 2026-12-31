"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";

/**
 * 术语浮层（需求 F-9.1）：正文里的行话不用跳走就能看懂。
 *
 * - 桌面：悬停 / 键盘聚焦就出卡；
 * - 手机：点一下出卡，再点或点空白收起（悬停不可靠，所以以点击为主）；
 * - 关闭键与 Esc 都能收，卡里给一个「去词典」的入口查全 20 条。
 */
export function TermTip({
  label,
  short,
  watch,
  group,
}: {
  label: string;
  short: string;
  watch?: string;
  group?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const [flip, setFlip] = useState(false);
  const tipId = useId();

  // 卡片贴到视口底部就往上翻，手机上一屏半的时候尤其明显
  useEffect(() => {
    if (!open) return;
    const el = tipRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setFlip(r.bottom > window.innerHeight - 12 && r.top > r.height + 24);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span className="term-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`term${open ? " on" : ""}`}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onClick={() => setOpen((v) => !v)}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") setOpen(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") setOpen(false);
        }}
        onFocus={() => setOpen(true)}
      >
        {label}
      </button>
      {open ? (
        <span className={`term-tip${flip ? " above" : ""}`} id={tipId} role="tooltip" ref={tipRef} data-flip={flip ? "1" : "0"}>
          <b className="tt-head">
            {label}
            {group ? <i className="tt-group">{group}</i> : null}
          </b>
          <span className="tt-body">{short}</span>
          {watch ? <span className="tt-watch">看的时候：{watch}</span> : null}
          <span className="tt-foot">
            <Link href="/glossary" onClick={() => setOpen(false)}>
              去词典看全 20 条 ↗
            </Link>
            <button type="button" className="tt-close" onClick={() => setOpen(false)} aria-label="收起">
              ×
            </button>
          </span>
        </span>
      ) : null}
    </span>
  );
}
