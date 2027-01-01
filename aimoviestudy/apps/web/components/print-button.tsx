"use client";

import { useEffect } from "react";

/**
 * 报告页的「打印 / 存为 PDF」按钮。
 * 报告本身是服务端渲染的普通页面，打印样式在 app/diagnosis.css 的 @media print 里：
 * 左栏、顶栏、右栏、页脚、底部 Tab 全部隐藏，只留 A4 一张。
 */
export function PrintButton({ autoprint = false }: { autoprint?: boolean }) {
  useEffect(() => {
    if (!autoprint) return;
    const t = setTimeout(() => window.print(), 600);
    return () => clearTimeout(t);
  }, [autoprint]);

  return (
    <button type="button" className="btn btn-primary btn-sm dgprint" onClick={() => window.print()} data-print>
      打印 / 存为 PDF
    </button>
  );
}
