import Link from "next/link";
import type { LegalDoc } from "@/content/legal";

/** 法务页的统一排版：crumb + 标题 + 段落/编号条目，样式在 app/legal.css */
export function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <>
      <div className="crumb">
        <Link href="/">首页</Link>
        <span>/</span>
        <span>{doc.crumb}</span>
      </div>

      <div className="legal">
        <h1>{doc.title}</h1>
        <p className="legal-lead">{doc.lead}</p>
        <p className="legal-meta">{doc.meta}</p>

        {doc.sections.map((s) => (
          <section key={s.title} id={s.anchor} className="legal-sec">
            <h2>{s.title}</h2>
            {s.paragraphs?.map((p) => (
              <p key={p.slice(0, 18)}>{p}</p>
            ))}
            {s.items ? (
              <ol>
                {s.items.map((it) => (
                  <li key={it.slice(0, 18)}>{it}</li>
                ))}
              </ol>
            ) : null}
          </section>
        ))}

        <div className="legal-foot">
          <span>还有问题？</span>
          <Link href="/rules" className="btn btn-ghost btn-sm">
            社区公约与 AI 标识
          </Link>
          <Link href="/about" className="btn btn-ghost btn-sm">
            关于取景
          </Link>
        </div>
      </div>
    </>
  );
}
