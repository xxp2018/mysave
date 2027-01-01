"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { TermDiagram } from "@/content/term-diagrams";

/**
 * 术语浮层（需求 F-9.1）：正文里的行话不用跳走就能看懂。
 *
 * - 桌面：悬停 / 键盘聚焦就出卡；
 * - 手机：点一下出卡，再点或点空白收起（悬停不可靠，所以以点击为主）；
 * - 关闭键、Esc、滚动都会收，卡里给一个「去词典」的入口查全 20 条。
 *
 * 卡是 position:fixed + 自己算坐标：早先用 absolute 贴着词走，词在行尾时卡片右半边
 * 会把整页撑宽（390 宽实测能撑到 476），连横向不溢出那条验收都跟着红。fixed 不参与
 * 滚动区计算，坐标再按视口夹一遍，就不会再把页面顶宽。
 */
export function TermTip({
  label,
  short,
  watch,
  group,
  termId,
}: {
  label: string;
  short: string;
  watch?: string;
  group?: string;
  /** 术语 id：有它才画得出示意图（v91）；缺了就当没图，不占位 */
  termId?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const tipRef = useRef<HTMLSpanElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const tipId = useId();

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const el = tipRef.current;
    const anchor = wrapRef.current;
    if (!el || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const w = el.offsetWidth || 300;
    const h = el.offsetHeight || 160;
    const pad = 12;
    const left = Math.min(Math.max(a.left, pad), Math.max(pad, window.innerWidth - pad - w));
    const fitsBelow = a.bottom + 8 + h <= window.innerHeight - pad;
    const above = !fitsBelow && a.top - 8 - h >= pad;
    const top = above ? a.top - 8 - h : a.bottom + 8;
    setPos({ left: Math.round(left), top: Math.round(Math.max(pad, top)), above });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node) && !tipRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("pointerdown", onDoc);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onDoc);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  return (
    <span className="term-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`term${open ? " on" : ""}`}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onClick={(e) => {
          // 术语常嵌在「整卡是链接」的知识卡里（<a class="lcard"> 包着正文）：
          // 不拦住默认行为的话，点术语会连带把外层链接激活、直接跳进课程页，
          // 浮层根本没机会展开（v91 验收第一次暴露的就是这个）。
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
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
        <span
          className={`term-tip${pos?.above ? " above" : ""}`}
          id={tipId}
          role="tooltip"
          ref={tipRef}
          data-flip={pos?.above ? "1" : "0"}
          style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
        >
          <b className="tt-head">
            {label}
            {group ? <i className="tt-group">{group}</i> : null}
          </b>
          {termId ? (
            <span className="tt-fig">
              <TermDiagram id={termId} />
            </span>
          ) : null}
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
