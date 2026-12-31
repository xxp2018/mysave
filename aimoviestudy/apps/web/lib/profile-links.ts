/**
 * 个人主页外链（需求 F-3.10：个人站 / 小红书 / B站，最多 2 条）。
 *
 * 库里只存 `{ kind, url }`，标题文案归这里 —— 运营想改叫法不用动数据。
 * 渲染前统一过一遍 `safeLinks`：老数据、手改库都可能塞进 javascript: 之类的东西，
 * 主页是公开可点的入口，这一层不能省。
 */

export const LINK_KINDS = ["site", "xhs", "bili"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

const LABEL: Record<LinkKind, string> = {
  site: "个人站",
  xhs: "小红书",
  bili: "B站",
};

export const LINK_KIND_OPTIONS: { kind: LinkKind; label: string; hint: string }[] = [
  { kind: "site", label: "个人站", hint: "作品集、个人主页、Notion 都行" },
  { kind: "xhs", label: "小红书", hint: "主页链接，不是单篇笔记" },
  { kind: "bili", label: "B站", hint: "个人空间链接" },
];

export function isLinkKind(v: string): v is LinkKind {
  return (LINK_KINDS as readonly string[]).includes(v);
}

export function linkLabel(kind: string): string {
  return isLinkKind(kind) ? LABEL[kind] : "外链";
}

/** 只放行 http(s)，最多 2 条；脏数据不会出现在页面上 */
export function safeLinks(raw: unknown): { kind: LinkKind; label: string; url: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { kind: LinkKind; label: string; url: string }[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const kind = String((item as { kind?: unknown }).kind ?? "");
    const url = String((item as { url?: unknown }).url ?? "").trim();
    if (!isLinkKind(kind) || !/^https?:\/\//i.test(url)) continue;
    if (out.some((l) => l.kind === kind)) continue;
    out.push({ kind, label: LABEL[kind], url });
    if (out.length >= 2) break;
  }
  return out;
}
